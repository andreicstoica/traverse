#!/usr/bin/env node

/**
 * Rebuild native modules after install since pnpm ignores build scripts by default.
 * This ensures better-sqlite3 and other native modules are built for the correct Node ABI.
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const nativeModules = [
  'better-sqlite3',
  'sharp',
  'onnxruntime-node',
  'tree-sitter',
  'tree-sitter-typescript',
];

// Sharp has multiple versions - handle all of them
const sharpVersions = ['0.32.6', '0.34.5'];

const nodeModulesPath = path.join(__dirname, '..', 'node_modules', '.pnpm');

function rebuildModule(moduleName, version = null) {
  try {
    // Find the module in pnpm's content-addressable store
    const searchPattern = version ? `${moduleName}@${version}` : `${moduleName}@`;
    const moduleDirs = fs.readdirSync(nodeModulesPath).filter(dir => 
      dir.startsWith(searchPattern)
    );

    if (moduleDirs.length === 0) {
      if (version) {
        console.log(`[rebuild-native] ${moduleName}@${version}: not found, skipping`);
      } else {
        console.log(`[rebuild-native] ${moduleName}: not found, skipping`);
      }
      return;
    }

    // Rebuild all matching versions
    for (const moduleDirName of moduleDirs) {
      const moduleDir = path.join(nodeModulesPath, moduleDirName, 'node_modules', moduleName);
      
      if (!fs.existsSync(moduleDir)) {
        console.log(`[rebuild-native] ${moduleName}@${moduleDirName.split('@')[1]}: directory not found, skipping`);
        continue;
      }

      const packageJsonPath = path.join(moduleDir, 'package.json');
      if (!fs.existsSync(packageJsonPath)) {
        console.log(`[rebuild-native] ${moduleName}@${moduleDirName.split('@')[1]}: package.json not found, skipping`);
        continue;
      }

      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
      const displayName = version ? `${moduleName}@${version}` : moduleName;
      
      // Try different build commands
      if (packageJson.scripts && packageJson.scripts['build-release']) {
        console.log(`[rebuild-native] Building ${displayName}...`);
        execSync('npm run build-release', { 
          cwd: moduleDir, 
          stdio: 'inherit',
          env: { ...process.env, npm_config_build_from_source: 'true' }
        });
      } else if (packageJson.scripts && packageJson.scripts.install) {
        console.log(`[rebuild-native] Running install script for ${displayName}...`);
        execSync('npm run install', { 
          cwd: moduleDir, 
          stdio: 'inherit',
          env: { ...process.env, npm_config_build_from_source: 'true' }
        });
      } else if (moduleName === 'sharp') {
        // Sharp uses a special install script and needs vendor libs
        console.log(`[rebuild-native] Installing ${displayName}...`);
        // Clean vendor and build dirs to ensure fresh install
        try {
          const vendorDir = path.join(moduleDir, 'vendor');
          const buildDir = path.join(moduleDir, 'build');
          if (fs.existsSync(vendorDir)) {
            fs.rmSync(vendorDir, { recursive: true, force: true });
          }
          if (fs.existsSync(buildDir)) {
            fs.rmSync(buildDir, { recursive: true, force: true });
          }
        } catch (err) {
          // Ignore cleanup errors
        }
        execSync('npm install --ignore-scripts=false', { 
          cwd: moduleDir, 
          stdio: 'inherit'
        });
      } else {
        console.log(`[rebuild-native] ${displayName}: no build script found, skipping`);
      }
    }
  } catch (error) {
    console.warn(`[rebuild-native] Failed to rebuild ${moduleName}${version ? `@${version}` : ''}:`, error.message);
  }
}

// Only rebuild if we're in a normal install (not during pnpm's own operations)
if (process.env.npm_config_user_agent && !process.env.npm_config_user_agent.includes('pnpm')) {
  console.log('[rebuild-native] Skipping (not a pnpm install)');
  process.exit(0);
}

console.log('[rebuild-native] Rebuilding native modules...');
nativeModules.forEach(moduleName => {
  if (moduleName === 'sharp') {
    // Rebuild all sharp versions
    sharpVersions.forEach(version => rebuildModule('sharp', version));
  } else {
    rebuildModule(moduleName);
  }
});
console.log('[rebuild-native] Done');
