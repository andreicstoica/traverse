---
title: Models
subtitle: Learn how to choose the right model for your use-case
---

The ElevenLabs Agents Platform provides a unified interface to connect your agent to multiple models and providers, offering flexibility, reliability, and cost optimization.

## Key features

- **Unified access**: Switch between providers and models with minimal code changes
- **High reliability**: Automatically cascade from one provider to another if one fails
- **Spend monitoring**: Monitor your spending across different models


## Supported models

Currently, the following models are natively supported and can be configured via the agent settings:

| Provider       | Model                 | 
| -------------- | --------------------- | 
| **ElevenLabs** | GLM-4.5-Air           |
|                | Qwen3-30B-A3B         | 
|                | GPT-OSS-120B          | 
| **Google**     | Gemini 2.5 Flash      |                             
|                | Gemini 2.5 Flash Lite |                             
|                | Gemini 2.0 Flash      |                             
|                | Gemini 2.0 Flash Lite |                             
| **OpenAI**     | GPT-5                 |                             
|                | GPT-5 Mini            |                             
|                | GPT-5 Nano            |                             
|                | GPT-4.1               |                             
|                | GPT-4.1 Mini          |                             
|                | GPT-4.1 Nano          |                             
|                | GPT-4o                |                             
|                | GPT-4o Mini           |                             
|                | GPT-4 Turbo           |                             
|                | GPT-3.5 Turbo         |                             
| **Anthropic**  | Claude Sonnet 4.5     |                             
|                | Claude Sonnet 4       |                             
|                | Claude Haiku 4.5      |                             
|                | Claude 3.7 Sonnet     |                             
|                | Claude 3.5 Sonnet     |                             
|                | Claude 3 Haiku        |                             

<Note>
  Pricing is typically denoted in USD per 1 million tokens unless specified otherwise. A token is a
  fundamental unit of text data for LLMs, roughly equivalent to 4 characters on average.
</Note>


### Custom LLM

Using your own custom LLM is supported by specifying the endpoint we should make requests to and providing credentials through our secure secret storage. Learn more about [custom LLM integration](/docs/agents-platform/customization/llm/custom-llm).

<Note>
  With EU data residency enabled, a small number of older Gemini and Claude LLMs are not available
  in ElevenLabs Agents to maintain compliance with EU data residency. Custom LLMs and OpenAI LLMs
  remain fully available. For more information please see [GDPR and data
  residency](/docs/product-guides/administration/data-residency).
</Note>

## Choosing a model

Selecting the most suitable LLM for your application involves considering several factors:

- **Task complexity**: More demanding or nuanced tasks generally benefit from more powerful models (e.g., OpenAI's GPT-4 series, Anthropic's Claude Sonnet 4, Google's Gemini 2.5 models)
- **Latency requirements**: For applications requiring real-time or near real-time responses, such as live voice conversations, models optimized for speed are preferable (e.g., Google's Gemini Flash series, Anthropic's Claude Haiku, OpenAI's GPT-4o-mini)
- **Context window size**: If your application needs to process, understand, or recall information from long conversations or extensive documents, select models with larger context windows
- **Cost-effectiveness**: Balance the desired performance and features against your budget. LLM prices can vary significantly, so analyze the pricing structure (input, output, and cache tokens) in relation to your expected usage patterns
- **HIPAA compliance**: If your application involves Protected Health Information (PHI), it is crucial to use an LLM that is designated as HIPAA compliant and ensure your entire data handling process meets regulatory standards

<Note>
  The maximum system prompt size is 2MB, which includes your agent's instructions, knowledge base
  content, and other system-level context.
</Note>


## Model configuration

### Temperature

Temperature controls the randomness of model responses. Lower values produce more consistent, focused outputs while higher values increase creativity and variation.

- **Low (0.0-0.3)**: Deterministic, consistent responses for structured interactions
- **Medium (0.4-0.7)**: Balanced creativity and consistency
- **High (0.8-1.0)**: Creative, varied responses for dynamic conversations

### Backup LLM configuration

Configure backup LLMs to ensure conversation continuity when the primary LLM fails or becomes unavailable.

**Configuration options:**

- **Default**: Uses ElevenLabs' recommended fallback sequence
- **Custom**: Define your own cascading sequence of backup models
- **Disabled**: No fallback (strongly discouraged for production)

<Warning>
  Disabling backup LLMs means conversations will end abruptly if your primary LLM fails or becomes
  unavailable. This is strongly discouraged for production use.
</Warning>


Learn more about [LLM cascading](/docs/agents-platform/customization/llm/llm-cascading).

### Thinking budget

Control how many internal reasoning tokens the model can use before responding. More tokens improve answer quality but slow down response time.

**Options:**

- **Disabled**: Fastest replies with no internal reasoning overhead
- **Low**: Minimal reasoning for quick responses
- **Medium**: Balanced reasoning and speed
- **High**: Maximum reasoning for complex queries

### Reasoning effort

Some models support configurable reasoning effort levels (None, Low, Medium, High).

**For conversational use-cases:**

Keep reasoning effort set to **None** to avoid the agent thinking too long, which can disrupt natural conversation flow.

**For workflow steps:**

Reasoning effort is perfect for workflow steps that require complex thought or decision-making where response time is less critical.

## Understanding pricing

- **Tokens**: LLM usage is typically billed based on the number of tokens processed. As a general guideline for English text, 100 tokens is approximately equivalent to 75 words
- **Input vs. output pricing**: Providers often differentiate pricing for input tokens (the data you send to the model) and output tokens (the data the model generates in response)
- **Cache pricing**:
  - `input_cache_read`: This refers to the cost associated with retrieving previously processed input data from a cache. Utilizing cached data can lead to cost savings if identical inputs are processed multiple times
  - `input_cache_write`: This is the cost associated with storing input data into a cache. Some LLM providers may charge for this operation
- The prices listed in this document are per 1 million tokens and are based on the information available at the time of writing. These prices are subject to change by the LLM providers

For the most accurate and current information on model capabilities, pricing, and terms of service, always consult the official documentation from the respective LLM providers (OpenAI, Google, Anthropic).

## HIPAA compliance

Certain LLMs available on our platform may be suitable for use in environments requiring HIPAA compliance, please see the [HIPAA compliance docs](/docs/agents-platform/legal/hipaa) for more details.

## Related resources

- [Custom LLM integration](/docs/agents-platform/customization/llm/custom-llm)
- [LLM cascading](/docs/agents-platform/guides/cascade)
- [Optimizing costs](/docs/agents-platform/customization/llm/optimising-cost)


---
title: Workflows
subtitle: Build sophisticated conversation flows with visual graph-based workflows
---

<Frame background="subtle">
  <iframe
    width="100%"
    height="400"
    src="https://www.youtube.com/embed/7gtzXAaA82I"
    title="Agent Workflows Walkthrough"
    frameborder="0"
    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
    allowfullscreen
  ></iframe>
</Frame>

## Overview

Agent Workflows provide a powerful visual interface for designing complex conversation flows in Agents Platform. Instead of relying on linear conversation paths, workflows enable you to create sophisticated, branching conversation graphs that adapt dynamically to user needs.

<Frame background="subtle">
  ![Workflow Overview](file:10b53f8a-9ea6-43cd-8fbc-c6f85a75972d)
</Frame>

## Node types

Workflows are composed of different node types, each serving a specific purpose in your conversation flow.

<Frame background="subtle">
  ![Node Types](file:2b2817ba-abf8-4dd2-a045-6c3d62cb5b1b)
</Frame>

### Subagent nodes

Subagent nodes allow you to modify agent behavior at specific points in your workflow. These modifications are applied on top of the base agent configuration, or can override the current agent's config completely, giving you fine-grained control over each conversation phase.
Any of an agent's configuration, tools available, and attached knowledge base items can be updated/overwitten.

<Tabs>
  <Tab title="General">
    <Frame background="subtle" style={{ maxWidth: 420, maxHeight: 500, overflow: "hidden" }}>
      <img
        src="file:5861825f-ef8b-4491-8672-7615b0ab338b"
        alt="Subagent Extra Agent Config"
        style={{ width: "100%", height: "auto", maxHeight: 500, objectFit: "contain", display: "block", margin: "0 auto" }}
      />
    </Frame>
    
    Modify core agent settings for this specific node:
    
    - **System Prompt**: Append or override system instructions to guide agent behavior
    - **LLM Selection**: Choose a different language model (e.g., switch from Gemini 2.0 Flash to a more powerful model for complex reasoning tasks)
    - **Voice Configuration**: Change voice settings including speed, tone, or even switch to a different voice
    
    **Use Cases:**
    - Use a more powerful LLM for complex decision-making nodes
    - Apply stricter conversation guidelines during sensitive information gathering
    - Change voice characteristics for different conversation phases
    - Modify agent personality for specific interaction types
  </Tab>

  <Tab title="Knowledge Base">

    <Frame background="subtle" style={{ maxWidth: 420, maxHeight: 500, overflow: "hidden" }}>
      <img
        src="file:6507f6f8-39ff-450d-83b7-ed77513978c5"
        alt="Subagent Extra Knowledge Base"
        style={{ width: "100%", height: "auto", maxHeight: 400, objectFit: "contain", display: "block", margin: "0 auto" }}
      />
    </Frame>

    Add node-specific knowledge without affecting the global knowledge base:

    - **Include Global Knowledge Base**: Toggle whether to include the agent's main knowledge base
    - **Additional Documents**: Add documents specific to this conversation phase
    - **Dynamic Knowledge**: Inject contextual information based on workflow state

    **Use Cases:**
    - Add product-specific documentation during sales conversations
    - Include compliance guidelines during authentication
    - Provide troubleshooting guides for support flows
    - Add pricing information only after qualification

  </Tab>

  <Tab title="Tools">

    <Frame background="subtle" style={{ maxWidth: 420, maxHeight: 500, overflow: "hidden" }}>
      <img
        src="file:e4b367a9-5b0e-4f75-b5ad-0236d02394c7"
        alt="Subagent Extra Tools"
        style={{ width: "100%", height: "auto", maxHeight: 400, objectFit: "contain", display: "block", margin: "0 auto" }}
      />
    </Frame>

    Manage which tools are available to the agent at this node:

    - **Include Global Tools**: Toggle whether to include tools from the main agent configuration
    - **Additional Tools**: Add tools specific to this workflow node (e.g., webhook tools like `book_meeting`)
    - **Tool Type**: Specify whether tools are webhooks, API calls, or other integrations

    **Use Cases:**
    - Add authentication tools only after initial qualification
    - Enable payment processing tools at checkout nodes
    - Provide CRM access after user verification
    - Add scheduling tools for appointment booking phases
    - Include webhook tools for specific actions like booking meetings

  </Tab>
  
</Tabs>

### Dispatch tool node

Tool nodes execute a specific tool call during conversation flow. Unlike tools within subagents, tool nodes are dedicated execution points that guarantee the tool is called.

<Frame background="subtle">
  ![Tool Node Result Edges](file:a787bb80-245b-4cb9-9b54-2ee7a3a0a4c4)
</Frame>

**Special Edge Configuration:**
Tool nodes have a unique edge type that allows routing to a new node based on the tool execution result. You can define:

- **Success path**: Where to route when the tool executes successfully
- **Failure path**: Where to route when the tool fails or returns an error

In future, futher branching conditions will be provided.

### Agent transfer node

Agent transfer node facilitate handoffs the conversation between different conversational agents, learn more [here](/docs/agents-platform/customization/tools/system-tools/agent-transfer).

### Transfer to number node

Transfer to number nodes transitions from a conversation with an AI agent to a human agent via phone systems, learn more [here](/docs/agents-platform/customization/tools/system-tools/transfer-to-human)

### End node

End call nodes terminate the conversation flow gracefully, learn more [here](/docs/agents-platform/customization/tools/system-tools/transfer-to-human#:~:text=System%20tools-,End%20call,-Language%20detection)

## Edges and flow control

Edges define how conversations flow between nodes in your workflow. They support sophisticated routing logic that enables dynamic, context-aware conversation paths.

<Frame background="subtle">
  ![Workflow Edges](file:4d29b343-9600-4a08-8de8-07b287057edc)
</Frame>

<Tabs>
  <Tab title="Forward Edges">
    Forward edges move the conversation to subsequent nodes in the workflow. They represent the primary flow of your conversation.

    <Frame background="subtle">
      ![Forward Edge Configuration](file:39823da0-3ac6-4c4c-8ece-acfc3020a0be)
    </Frame>

  </Tab>

  <Tab title="Backward Edges">
    Backward edges allow conversations to loop back to previous nodes, enabling iterative interactions and retry logic.

    <Frame background="subtle">
      ![Backward Edge Configuration](file:914011c6-12dd-45ea-a37f-4b7898e9f390)
    </Frame>

    **Use Cases:**
    - Retry failed authentication attempts
    - Loop back for additional information gathering
    - Re-qualification after changes in user requirements
    - Iterative troubleshooting processes

  </Tab>
</Tabs>

<Tabs>
      <Tab title="LLM Condition">
        Use LLM conditions to create dynamic conversation flows based on natural language evaluation. The LLM evaluates conditions in real-time to determine the appropriate path.

        <Frame background="subtle">
          ![LLM Condition Agent Transfer](file:c32894de-b68e-44d1-ba92-47336b29e446)
        </Frame>

        **Configuration Options:**
        - **Label**: Human-readable description of the edge condition (not processed by LLM)
        - **LLM Condition**: Natural language condition evaluated by the LLM

      </Tab>

      <Tab title="Expression">
        Use expressions to create conditional logic based on variables and structured data.

        <Frame background="subtle">
          ![Expression Agent Transfer](file:4fc24f4b-8d9c-44ac-8a68-9d047fe96fd7)
        </Frame>

        **Configuration Options:**
        - **Label**: Human-readable description of the edge condition (not processed by LLM)
        - **Expression**: Deterministic evaluation criteria based on data structure

      </Tab>

      <Tab title="None">
        Unconditional transitions automatically move the conversation to the next node without any conditions.

        <Frame background="subtle">
          ![Unconditional Agent Transfer](file:2b923e79-0148-4ac3-b3a7-230630e8a04c)
        </Frame>

        **Use Cases:**
        - Sequential steps that always follow one another
        - Automatic progression after completing an action
        - Default fallback paths

      </Tab>
    </Tabs>

---
title: Retrieval-Augmented Generation
subtitle: Enhance your agent with large knowledge bases using RAG.
---

## Overview

**Retrieval-Augmented Generation (RAG)** enables your agent to access and use large knowledge bases during conversations. Instead of loading entire documents into the context window, RAG retrieves only the most relevant information for each user query, allowing your agent to:

- Access much larger knowledge bases than would fit in a prompt
- Provide more accurate, knowledge-grounded responses
- Reduce hallucinations by referencing source material
- Scale knowledge without creating multiple specialized agents

RAG is ideal for agents that need to reference large documents, technical manuals, or extensive
knowledge bases that would exceed the context window limits of traditional prompting.
RAG adds on slight latency to the response time of your agent, around 500ms.

<iframe
  width="100%"
  height="400"
  src="https://www.youtube-nocookie.com/embed/aFeJO7W0DIk"
  title="YouTube video player"
  frameborder="0"
  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
  allowfullscreen
></iframe>

## How RAG works

When RAG is enabled, your agent processes user queries through these steps:

1. **Query processing**: The user's question is analyzed and reformulated for optimal retrieval.
2. **Embedding generation**: The processed query is converted into a vector embedding that represents the user's question.
3. **Retrieval**: The system finds the most semantically similar content from your knowledge base.
4. **Response generation**: The agent generates a response using both the conversation context and the retrieved information.

This process ensures that relevant information to the user's query is passed to the LLM to generate a factually correct answer.

## Guide

### Prerequisites

- An [ElevenLabs account](https://elevenlabs.io)
- A configured ElevenLabs [Conversational Agent](/docs/agents-platform/quickstart)
- At least one document added to your agent's knowledge base

<Steps>
    <Step title="Enable RAG for your agent">
        In your agent's settings, navigate to the **Knowledge Base** section and toggle on the **Use RAG** option.

        <Frame background="subtle">
        <img src="file:25aa7119-6869-4bdc-80cb-3168485d742d" alt="Toggle switch to enable RAG in the agent settings" />
        </Frame>
    </Step>

    <Step title="Configure RAG settings (optional)">
    After enabling RAG, you'll see additional configuration options in the **Advanced** tab:
    - **Embedding model**: Select the model that will convert text into vector embeddings
    - **Maximum document chunks**: Set the maximum amount of retrieved content per query
    - **Maximum vector distance**: Set the maximum distance between the query and the retrieved chunks

    These parameters could impact latency. They also could impact LLM cost.
    For example, retrieving more chunks increases cost.
    Increasing vector distance allows for more context to be passed, but potentially less relevant context.
    This may affect quality and you should experiment with different parameters to find the best results.

    <Frame background="subtle">
        <img
        src="file:bc5e5a4c-d9f1-4e19-adcc-6bba7aa92b70"
        alt="RAG configuration options including embedding model selection"
        />
    </Frame>
    </Step>

    <Step title="Knowledge base indexing">
    Each document in your knowledge base needs to be indexed before it can be used with RAG. This
    process happens automatically when a document is added to an agent with RAG enabled.
    <Info>
        Indexing may take a few minutes for large documents. You can check the indexing status in the
        knowledge base list.
    </Info>
    </Step>

    <Step title="Configure document usage modes (optional)">
        For each document in your knowledge base, you can choose how it's used:

        - **Auto (default)**: The document is only retrieved when relevant to the query
        - **Prompt**: The document is always included in the system prompt, regardless of relevance, but can also be retrieved by RAG

        <Frame background="subtle">
            <img
                src="file:01a39704-e652-40ff-87f4-f70b5e45d192"
                alt="Document usage mode options in the knowledge base"
            />
        </Frame>

        <Warning>
            Setting too many documents to "Prompt" mode may exceed context limits. Use this option sparingly
            for critical information.
        </Warning>
    </Step>

    <Step title="Test your RAG-enabled agent">
      After saving your configuration, test your agent by asking questions related to your knowledge base. The agent should now be able to retrieve and reference specific information from your documents.

    </Step>

</Steps>

## Usage limits

To ensure fair resource allocation, ElevenLabs enforces limits on the total size of documents that can be indexed for RAG per workspace, based on subscription tier.

The limits are as follows:

| Subscription Tier | Total Document Size Limit | Notes                                                |
| :---------------- | :------------------------ | :--------------------------------------------------- |
| Free              | 1MB                       | Indexes may be deleted after inactivity.             |
| Starter           | 2MB                       |                                                      |
| Creator           | 20MB                      |                                                      |
| Pro               | 100MB                     |                                                      |
| Scale             | 500MB                     |                                                      |
| Business          | 1GB                       |                                                      |
| Enterprise        | 1GB                       | Higher limits available based on tier and agreement. |

**Note:**

- These limits apply to the total **original file size** of documents indexed for RAG, not the internal storage size of the RAG index itself (which can be significantly larger).
- Documents smaller than 500 bytes cannot be indexed for RAG and will automatically be used in the prompt instead.

## API implementation

You can also implement RAG through the [API](/docs/api-reference/knowledge-base/compute-rag-index):

<CodeBlocks>

```python
from elevenlabs import ElevenLabs
import time

# Initialize the ElevenLabs client
elevenlabs = ElevenLabs(api_key="your-api-key")

# First, index a document for RAG
document_id = "your-document-id"
embedding_model = "e5_mistral_7b_instruct"

# Trigger RAG indexing
response = elevenlabs.conversational_ai.knowledge_base.document.compute_rag_index(
    documentation_id=document_id,
    model=embedding_model
)

# Check indexing status
while response.status not in ["SUCCEEDED", "FAILED"]:
    time.sleep(5)  # Wait 5 seconds before checking status again
    response = elevenlabs.conversational_ai.knowledge_base.document.compute_rag_index(
        documentation_id=document_id,
        model=embedding_model
    )

# Then update agent configuration to use RAG
agent_id = "your-agent-id"

# Get the current agent configuration
agent_config = elevenlabs.conversational_ai.agents.get(agent_id=agent_id)

# Enable RAG in the agent configuration
agent_config.agent.prompt.rag = {
    "enabled": True,
    "embedding_model": "e5_mistral_7b_instruct",
    "max_documents_length": 10000
}

# Update document usage mode if needed
for i, doc in enumerate(agent_config.agent.prompt.knowledge_base):
    if doc.id == document_id:
        agent_config.agent.prompt.knowledge_base[i].usage_mode = "auto"

# Update the agent configuration
elevenlabs.conversational_ai.agents.update(
    agent_id=agent_id,
    conversation_config=agent_config.agent
)

```

```javascript
// First, index a document for RAG
async function enableRAG(documentId, agentId, apiKey) {
  try {
    // Initialize the ElevenLabs client
    const { ElevenLabs } = require('elevenlabs');
    const elevenlabs = new ElevenLabs({
      apiKey: apiKey,
    });

    // Start document indexing for RAG
    let response = await elevenlabs.conversationalAi.knowledgeBase.document.computeRagIndex(
      documentId,
      {
        model: 'e5_mistral_7b_instruct',
      }
    );

    // Check indexing status until completion
    while (response.status !== 'SUCCEEDED' && response.status !== 'FAILED') {
      await new Promise((resolve) => setTimeout(resolve, 5000)); // Wait 5 seconds
      response = await elevenlabs.conversationalAi.knowledgeBase.document.computeRagIndex(
        documentId,
        {
          model: 'e5_mistral_7b_instruct',
        }
      );
    }

    if (response.status === 'FAILED') {
      throw new Error('RAG indexing failed');
    }

    // Get current agent configuration
    const agentConfig = await elevenlabs.conversationalAi.agents.get(agentId);

    // Enable RAG in the agent configuration
    const updatedConfig = {
      conversation_config: {
        ...agentConfig.agent,
        prompt: {
          ...agentConfig.agent.prompt,
          rag: {
            enabled: true,
            embedding_model: 'e5_mistral_7b_instruct',
            max_documents_length: 10000,
          },
        },
      },
    };

    // Update document usage mode if needed
    if (agentConfig.agent.prompt.knowledge_base) {
      agentConfig.agent.prompt.knowledge_base.forEach((doc, index) => {
        if (doc.id === documentId) {
          updatedConfig.conversation_config.prompt.knowledge_base[index].usage_mode = 'auto';
        }
      });
    }

    // Update the agent configuration
    await elevenlabs.conversationalAi.agents.update(agentId, updatedConfig);

    console.log('RAG configuration updated successfully');
    return true;
  } catch (error) {
    console.error('Error configuring RAG:', error);
    throw error;
  }
}

// Example usage
// enableRAG('your-document-id', 'your-agent-id', 'your-api-key')
//   .then(() => console.log('RAG setup complete'))
//   .catch(err => console.error('Error:', err));
```

</CodeBlocks>


https://elevenlabs.io/docs/agents-platform/guides/eleven-labs-docs-agent



---
title: Vite (Javascript)
subtitle: >-
  Learn how to create a web application that enables voice conversations with
  ElevenLabs AI agents
---

This tutorial will guide you through creating a web client that can interact with a ElevenLabs agent. You'll learn how to implement real-time voice conversations, allowing users to speak with an AI agent that can listen, understand, and respond naturally using voice synthesis.

<Note>
  Looking to build with React/Next.js? Check out our [Next.js
  guide](/docs/agents-platform/guides/quickstarts/next-js)
</Note>

## What You'll Need

1. An ElevenLabs agent created following [this guide](/docs/agents-platform/quickstart)
2. `npm` installed on your local system
3. Basic knowledge of JavaScript

<Note>
  Looking for a complete example? Check out our [Vanilla JS demo on
  GitHub](https://github.com/elevenlabs/elevenlabs-examples/tree/main/examples/conversational-ai/javascript).
</Note>

## Project Setup

<Steps>
    <Step title="Create a Project Directory">
        Open a terminal and create a new directory for your project:

        ```bash
        mkdir elevenlabs-conversational-ai
        cd elevenlabs-conversational-ai
        ```
    </Step>

    <Step title="Initialize npm and Install Dependencies">
        Initialize a new npm project and install the required packages:

        ```bash
        npm init -y
        npm install vite @elevenlabs/client
        ```
    </Step>

    <Step title="Set up Basic Project Structure">
        Add this to your `package.json`:

        ```json package.json {4}
        {
            "scripts": {
                ...
                "dev:frontend": "vite"
            }
        }
        ```

        Create the following file structure:

        ```shell {2,3}
        elevenlabs-conversational-ai/
        ├── index.html
        ├── script.js
        ├── package-lock.json
        ├── package.json
        └── node_modules
        ```
    </Step>

</Steps>

## Implementing the Voice Chat Interface

<Steps>
    <Step title="Create the HTML Interface">
        In `index.html`, set up a simple user interface:

        <Frame background="subtle">![](file:60c8f1e3-b5f9-4b91-ab77-64b7335d6c8d)</Frame>

        ```html index.html
        <!DOCTYPE html>
        <html lang="en">
            <head>
                <meta charset="UTF-8" />
                <meta name="viewport" content="width=device-width, initial-scale=1.0" />
                <title>ElevenLabs Agents</title>
            </head>
            <body style="font-family: Arial, sans-serif; text-align: center; padding: 50px;">
                <h1>ElevenLabs Agents</h1>
                <div style="margin-bottom: 20px;">
                    <button id="startButton" style="padding: 10px 20px; margin: 5px;">Start Conversation</button>
                    <button id="stopButton" style="padding: 10px 20px; margin: 5px;" disabled>Stop Conversation</button>
                </div>
                <div style="font-size: 18px;">
                    <p>Status: <span id="connectionStatus">Disconnected</span></p>
                    <p>Agent is <span id="agentStatus">listening</span></p>
                </div>
                <script type="module" src="../images/script.js"></script>
            </body>
        </html>
        ```



    </Step>

    <Step title="Implement the Conversation Logic">
        In `script.js`, implement the functionality:

        ```javascript script.js
        import { Conversation } from '@elevenlabs/client';

        const startButton = document.getElementById('startButton');
        const stopButton = document.getElementById('stopButton');
        const connectionStatus = document.getElementById('connectionStatus');
        const agentStatus = document.getElementById('agentStatus');

        let conversation;

        async function startConversation() {
            try {
                // Request microphone permission
                await navigator.mediaDevices.getUserMedia({ audio: true });

                // Start the conversation
                conversation = await Conversation.startSession({
                    agentId: 'YOUR_AGENT_ID', // Replace with your agent ID
                    onConnect: () => {
                        connectionStatus.textContent = 'Connected';
                        startButton.disabled = true;
                        stopButton.disabled = false;
                    },
                    onDisconnect: () => {
                        connectionStatus.textContent = 'Disconnected';
                        startButton.disabled = false;
                        stopButton.disabled = true;
                    },
                    onError: (error) => {
                        console.error('Error:', error);
                    },
                    onModeChange: (mode) => {
                        agentStatus.textContent = mode.mode === 'speaking' ? 'speaking' : 'listening';
                    },
                });
            } catch (error) {
                console.error('Failed to start conversation:', error);
            }
        }

        async function stopConversation() {
            if (conversation) {
                await conversation.endSession();
                conversation = null;
            }
        }

        startButton.addEventListener('click', startConversation);
        stopButton.addEventListener('click', stopConversation);
        ```
    </Step>

    <Step title="Start the frontend server">
      ```shell
      npm run dev:frontend
      ```
    </Step>

</Steps>

<Note>Make sure to replace `'YOUR_AGENT_ID'` with your actual agent ID from ElevenLabs.</Note>

<Accordion title="(Optional) Authenticate with a Signed URL">
    <Note>
        This authentication step is only required for private agents. If you're using a public agent, you can skip this section and directly use the `agentId` in the `startSession` call.
    </Note>

    <Steps>
        <Step title="Create Environment Variables">
            Create a `.env` file in your project root:

            ```env .env
            ELEVENLABS_API_KEY=your-api-key-here
            AGENT_ID=your-agent-id-here
            ```

            <Warning>
                Make sure to add `.env` to your `.gitignore` file to prevent accidentally committing sensitive credentials.
            </Warning>
        </Step>

        <Step title="Setup the Backend">
            1. Install additional dependencies:
            ```bash
            npm install express cors dotenv
            ```

            2. Create a new folder called `backend`:
            ```shell {2}
            elevenlabs-conversational-ai/
            ├── backend
            ...
            ```
        </Step>

        <Step title="Create the Server">
            ```javascript backend/server.js
            require("dotenv").config();

            const express = require("express");
            const cors = require("cors");

            const app = express();
            app.use(cors());
            app.use(express.json());

            const PORT = process.env.PORT || 3001;

            app.get("/api/get-signed-url", async (req, res) => {
                try {
                    const response = await fetch(
                        `https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=${process.env.AGENT_ID}`,
                        {
                            headers: {
                                "xi-api-key": process.env.ELEVENLABS_API_KEY,
                            },
                        }
                    );

                    if (!response.ok) {
                        throw new Error("Failed to get signed URL");
                    }

                    const data = await response.json();
                    res.json({ signedUrl: data.signed_url });
                } catch (error) {
                    console.error("Error:", error);
                    res.status(500).json({ error: "Failed to generate signed URL" });
                }
            });

            app.listen(PORT, () => {
                console.log(`Server running on http://localhost:${PORT}`);
            });
            ```
        </Step>

        <Step title="Update the Client Code">
            Modify your `script.js` to fetch and use the signed URL:

            ```javascript script.js {2-10,16,19,20}
            // ... existing imports and variables ...

            async function getSignedUrl() {
                const response = await fetch('http://localhost:3001/api/get-signed-url');
                if (!response.ok) {
                    throw new Error(`Failed to get signed url: ${response.statusText}`);
                }
                const { signedUrl } = await response.json();
                return signedUrl;
            }

            async function startConversation() {
                try {
                    await navigator.mediaDevices.getUserMedia({ audio: true });

                    const signedUrl = await getSignedUrl();

                    conversation = await Conversation.startSession({
                        signedUrl,
                        // agentId has been removed...
                        onConnect: () => {
                            connectionStatus.textContent = 'Connected';
                            startButton.disabled = true;
                            stopButton.disabled = false;
                        },
                        onDisconnect: () => {
                            connectionStatus.textContent = 'Disconnected';
                            startButton.disabled = false;
                            stopButton.disabled = true;
                        },
                        onError: (error) => {
                            console.error('Error:', error);
                        },
                        onModeChange: (mode) => {
                            agentStatus.textContent = mode.mode === 'speaking' ? 'speaking' : 'listening';
                        },
                    });
                } catch (error) {
                    console.error('Failed to start conversation:', error);
                }
            }

            // ... rest of the code ...
            ```

            <Warning>

                Signed URLs expire after a short period. However, any conversations initiated before expiration will continue uninterrupted. In a production environment, implement proper error handling and URL refresh logic for starting new conversations.

            </Warning>
        </Step>

        <Step title="Update the package.json">
            ```json package.json {4,5}
            {
                "scripts": {
                    ...
                    "dev:backend": "node backend/server.js",
                    "dev": "npm run dev:frontend & npm run dev:backend"
                }
            }
            ```
        </Step>

        <Step title="Run the Application">
            Start the application with:

            ```bash
            npm run dev
            ```
        </Step>
    </Steps>

</Accordion>

## Next Steps

Now that you have a basic implementation, you can:

1. Add visual feedback for voice activity
2. Implement error handling and retry logic
3. Add a chat history display
4. Customize the UI to match your brand

<Info>
  For more advanced features and customization options, check out the
  [@elevenlabs/client](https://www.npmjs.com/package/@elevenlabs/client) package.
</Info>
