import type { Database as DatabaseType } from 'better-sqlite3';
import { retrieve, type InternalSymbolScore } from '../retrieval/hybridRetriever';
import type {
    TracePlanPayload,
    TraceReadyEvent,
    TraceStepPayload,
    TraceStepRole,
} from '../../types/traverse';
import { buildStepSummary, type SymbolMetadata } from './stepSummaries';

const MAX_TRACE_NODES = 12;
const MAX_GRAPH_DEPTH = 2;
const MAX_BRANCHING = 3;

interface SubgraphNode {
    symbolId: number;
    depth: number;
    score: number;
}

interface NeighborRow {
    neighborId: number;
}

interface GraphEdge {
    src: number;
    dst: number;
}

interface PlanTraceOptions {
    topK?: number;
    onReady?: (event: TraceReadyEvent) => void | Promise<void>;
    onStep?: (step: TraceStepPayload) => void | Promise<void>;
    conversationId: string;
}

export async function planTrace(
    db: DatabaseType,
    workspaceRoot: string,
    question: string,
    options: PlanTraceOptions
): Promise<TracePlanPayload> {
    const topK = options.topK ?? 5;
    const retrievalResults = await retrieve(db, workspaceRoot, question, topK);
    if (retrievalResults.length === 0) {
        const emptyPlan: TracePlanPayload = {
            question,
            seeds: [],
            totalSteps: 0,
            steps: [],
        };
        await options.onReady?.({
            workspaceRoot,
            conversationId: options.conversationId,
            question,
            totalSteps: 0,
        });
        return emptyPlan;
    }

    const seedCount = Math.min(3, retrievalResults.length);
    const seeds = retrievalResults.slice(0, seedCount).map((s) => s.symbolId);
    const scoreMap = new Map<number, number>(
        retrievalResults.map(({ symbolId, score }) => [symbolId, score])
    );

    const subgraph = buildMiniSubgraph(db, seeds, scoreMap);
    const nodeIds = Array.from(subgraph.keys());
    if (nodeIds.length === 0) {
        const emptyPlan: TracePlanPayload = {
            question,
            seeds,
            totalSteps: 0,
            steps: [],
        };
        await options.onReady?.({
            workspaceRoot,
            conversationId: options.conversationId,
            question,
            totalSteps: 0,
        });
        return emptyPlan;
    }

    const graphEdges = fetchEdgesForNodes(db, nodeIds);
    const symbolMetadata = fetchSymbolMetadata(db, nodeIds);
    const orderedNodes = orderNodes(db, subgraph, graphEdges, seeds, retrievalResults);

    await options.onReady?.({
        workspaceRoot,
        conversationId: options.conversationId,
        question,
        totalSteps: orderedNodes.length,
    });

    const fileCache = new Map<string, string[]>();

    const summaryPromises = orderedNodes.map((node, index) => {
        return (async () => {
            const meta = symbolMetadata.get(node.symbolId);
            if (!meta) {
                return null;
            }

            const summary = await buildStepSummary(db, workspaceRoot, meta, fileCache);
            const step: TraceStepPayload = {
                stepIndex: index,
                symbolId: node.symbolId,
                file: meta.file,
                symbol: meta.symbol,
                startLine: meta.startLine,
                endLine: meta.endLine,
                depth: node.depth,
                role: classifyRole(node.symbolId, seeds, graphEdges),
                summaryId: summary.summaryId,
                summaryText: summary.summaryText,
                ttsText: summary.ttsText,
                score: node.score,
            };

            return step;
        })();
    });

    const summaryResults = await Promise.allSettled(summaryPromises);
    summaryResults.forEach((result) => {
        if (result.status === 'rejected') {
            console.error('[TracePlanner] Step summary failed:', result.reason);
        }
    });
    const steps: TraceStepPayload[] = summaryResults
        .filter((result): result is PromiseFulfilledResult<TraceStepPayload | null> => result.status === 'fulfilled')
        .map((result) => result.value)
        .filter((step): step is TraceStepPayload => step !== null)
        .sort((a, b) => a.stepIndex - b.stepIndex);

    // Invoke onStep callbacks in the correct order after sorting
    if (options.onStep) {
        for (const step of steps) {
            await options.onStep(step);
        }
    }

    return {
        question,
        seeds,
        totalSteps: steps.length,
        steps,
    };
}

function buildMiniSubgraph(
    db: DatabaseType,
    seeds: number[],
    scoreMap: Map<number, number>
): Map<number, SubgraphNode> {
    const visited = new Map<number, SubgraphNode>();
    const queue: Array<{ id: number; depth: number }> = [];

    seeds.forEach((seed) => {
        queue.push({ id: seed, depth: 0 });
    });

    while (queue.length > 0 && visited.size < MAX_TRACE_NODES) {
        const { id, depth } = queue.shift()!;
        if (visited.has(id)) {
            continue;
        }
        const score = scoreMap.get(id) ?? 0.01;
        visited.set(id, { symbolId: id, depth, score });

        if (depth >= MAX_GRAPH_DEPTH) {
            continue;
        }

        const neighbors = fetchNeighborIds(db, id).slice(0, MAX_BRANCHING);
        neighbors.forEach((neighborId) => {
            if (!visited.has(neighborId)) {
                queue.push({ id: neighborId, depth: depth + 1 });
            }
        });
    }

    return visited;
}

function fetchNeighborIds(db: DatabaseType, symbolId: number): number[] {
    const rows = db
        .prepare(
            `
            SELECT dst_sym AS neighborId FROM relations WHERE src_sym = ?
            UNION
            SELECT src_sym AS neighborId FROM relations WHERE dst_sym = ?
        `
        )
        .all(symbolId, symbolId) as NeighborRow[];

    return rows.map((row) => row.neighborId).filter((id) => id !== symbolId);
}

function fetchEdgesForNodes(db: DatabaseType, nodeIds: number[]): GraphEdge[] {
    if (nodeIds.length === 0) {
        return [];
    }
    const json = JSON.stringify(nodeIds);
    return db
        .prepare(
            `
            SELECT src_sym AS src, dst_sym AS dst
            FROM relations
            WHERE src_sym IN (SELECT value FROM json_each(?))
              AND dst_sym IN (SELECT value FROM json_each(?))
        `
        )
        .all(json, json) as GraphEdge[];
}

function fetchSymbolLayers(db: DatabaseType, nodeIds: number[]): Map<number, string> {
    if (nodeIds.length === 0) {
        return new Map();
    }
    const json = JSON.stringify(nodeIds);
    const rows = db
        .prepare(
            `
            SELECT s.id as symbolId, s.layer as layer
            FROM symbols s
            WHERE s.id IN (SELECT value FROM json_each(?))
        `
        )
        .all(json) as Array<{ symbolId: number; layer: string }>;

    const map = new Map<number, string>();
    rows.forEach((row) => {
        map.set(row.symbolId, row.layer || 'unknown');
    });
    return map;
}

function fetchSymbolMetadata(db: DatabaseType, nodeIds: number[]): Map<number, SymbolMetadata> {
    if (nodeIds.length === 0) {
        return new Map();
    }
    const json = JSON.stringify(nodeIds);
    const rows = db
        .prepare(
            `
            SELECT s.id as symbolId,
                   s.file as file,
                   s.name as symbol,
                   s.start_line as startLine,
                   s.end_line as endLine,
                   c.text_hash as textHash
            FROM symbols s
            LEFT JOIN chunks c ON c.symbol_id = s.id
            WHERE s.id IN (SELECT value FROM json_each(?))
        `
        )
        .all(json) as SymbolMetadata[];

    const map = new Map<number, SymbolMetadata>();
    rows.forEach((row) => {
        map.set(row.symbolId, row);
    });
    return map;
}

function orderNodes(
    db: DatabaseType,
    subgraph: Map<number, SubgraphNode>,
    edges: GraphEdge[],
    seeds: number[],
    retrievalResults: InternalSymbolScore[]
): SubgraphNode[] {
    const seedSet = new Set(seeds);
    const roleMap = new Map<number, TraceStepRole>();

    edges.forEach(({ src, dst }) => {
        if (seedSet.has(dst) && !seedSet.has(src)) {
            roleMap.set(src, 'dependency');
        } else if (seedSet.has(src) && !seedSet.has(dst)) {
            roleMap.set(dst, 'dependent');
        }
    });

    const seedOrder = new Map<number, number>();
    retrievalResults.forEach(({ symbolId }, index) => {
        seedOrder.set(symbolId, index);
    });

    // Fetch layer information for all nodes
    const nodeIds = Array.from(subgraph.keys());
    const layerMap = fetchSymbolLayers(db, nodeIds);

    const byRole = {
        dependency: [] as SubgraphNode[],
        seed: [] as SubgraphNode[],
        dependent: [] as SubgraphNode[],
        context: [] as SubgraphNode[],
    };

    subgraph.forEach((node) => {
        if (seedSet.has(node.symbolId)) {
            byRole.seed.push(node);
            return;
        }
        const role = roleMap.get(node.symbolId) ?? 'context';
        byRole[role].push(node);
    });

    // Layer order for directional flow: ui -> server -> db
    const getLayerOrder = (layer: string): number => {
        switch (layer) {
            case 'ui': return 0;
            case 'server': return 1;
            case 'db': return 2;
            default: return 3;
        }
    };

    const sortByLayerDepthScore = (a: SubgraphNode, b: SubgraphNode) => {
        // First sort by layer (ui -> server -> db)
        const layerA = layerMap.get(a.symbolId) || 'unknown';
        const layerB = layerMap.get(b.symbolId) || 'unknown';
        const layerOrderA = getLayerOrder(layerA);
        const layerOrderB = getLayerOrder(layerB);
        if (layerOrderA !== layerOrderB) {
            return layerOrderA - layerOrderB;
        }

        // Then by depth
        if (a.depth !== b.depth) {
            return a.depth - b.depth;
        }

        // Then by score
        if (a.score !== b.score) {
            return b.score - a.score;
        }

        return a.symbolId - b.symbolId;
    };

    const sortByDepthScore = (a: SubgraphNode, b: SubgraphNode) => {
        if (a.depth !== b.depth) {
            return a.depth - b.depth;
        }
        if (a.score !== b.score) {
            return b.score - a.score;
        }
        return a.symbolId - b.symbolId;
    };

    const sortSeeds = (a: SubgraphNode, b: SubgraphNode) => {
        const orderA = seedOrder.get(a.symbolId) ?? Number.MAX_SAFE_INTEGER;
        const orderB = seedOrder.get(b.symbolId) ?? Number.MAX_SAFE_INTEGER;
        if (orderA !== orderB) {
            return orderA - orderB;
        }
        return sortByLayerDepthScore(a, b);
    };

    return [
        ...byRole.seed.sort(sortSeeds),
        ...byRole.dependency.sort(sortByLayerDepthScore),
        ...byRole.dependent.sort(sortByLayerDepthScore),
        ...byRole.context.sort(sortByLayerDepthScore),
    ].slice(0, MAX_TRACE_NODES);
}

function classifyRole(
    symbolId: number,
    seeds: number[],
    edges: GraphEdge[]
): TraceStepRole {
    if (seeds.includes(symbolId)) {
        return 'seed';
    }

    for (const edge of edges) {
        if (edge.dst === symbolId && seeds.includes(edge.src)) {
            return 'dependent';
        }
        if (edge.src === symbolId && seeds.includes(edge.dst)) {
            return 'dependency';
        }
    }

    return 'context';
}
