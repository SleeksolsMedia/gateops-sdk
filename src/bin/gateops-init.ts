#!/usr/bin/env node

/**
 * GateOps SDK Initialization CLI - v0.4.0
 * 
 * New Architecture:
 * - SDK writes logs to USER's database
 * - SDK sends connection string to Panel
 * - Panel connects to user's DB in background (3 attempts)
 * - If Panel can't connect → SDK sends data to Panel API
 */

import { Command } from 'commander';
import inquirer from 'inquirer';
import chalk from 'chalk';
import * as fs from 'fs';
import * as path from 'path';
import { verifyCredentials, sendEndpoints, registerDatabase } from '../sync';
import { initializeDatabase, parseDatabaseUrl } from '../db';
import { DatabaseConfig } from '../db/types';
import { PANEL_BASE_URL } from '../config';

const PANEL_FRONTEND_URL = PANEL_BASE_URL.replace('/api', '').replace(':4000', ':3000');

const getGateopsDir = () => path.join(process.cwd(), '.gateops');
const getConfigPath = () => path.join(getGateopsDir(), 'config.json');
const getEndpointsPath = () => path.join(getGateopsDir(), 'endpoints.json');

interface GateOpsConfig {
    username?: string;
    databaseUrl?: string;
    databaseType?: string;
    sdkMode?: string;
    lastSync?: string;
}

interface FoundDatabase {
    envVar: string;
    url: string;
    type: string;
    preview: string;
}

function loadConfig(): GateOpsConfig {
    const configPath = getConfigPath();
    if (fs.existsSync(configPath)) {
        try { return JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch { return {}; }
    }
    return {};
}

function saveConfig(config: GateOpsConfig): void {
    const gateopsDir = getGateopsDir();
    if (!fs.existsSync(gateopsDir)) fs.mkdirSync(gateopsDir, { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2));
}

function isValidDbUrl(url: string): boolean {
    if (!url) return false;
    const placeholders = ['your-', 'your_', 'example', 'placeholder', 'changeme', '<', '>', 'xxx', 'TODO', 'FIXME'];
    for (const p of placeholders) { if (url.toLowerCase().includes(p.toLowerCase())) return false; }
    if (!url.match(/^(postgres|postgresql|mysql|mongodb|mongodb\+srv|sqlite):\/\//)) return false;
    return true;
}

function getUrlPreview(url: string): string {
    try {
        const parsed = new URL(url);
        if (parsed.password) parsed.password = '****';
        return parsed.toString().substring(0, 60) + (url.length > 60 ? '...' : '');
    } catch { return url.substring(0, 60) + (url.length > 60 ? '...' : ''); }
}

function getDbType(url: string): string {
    if (url.startsWith('mongodb')) return 'MongoDB';
    if (url.startsWith('postgres')) return 'PostgreSQL';
    if (url.startsWith('mysql')) return 'MySQL';
    if (url.startsWith('sqlite')) return 'SQLite';
    return 'Unknown';
}

function isLocalhostUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return ['localhost', '127.0.0.1', '0.0.0.0'].includes(parsed.hostname);
    } catch { return false; }
}

function replaceHostInUrl(url: string, newHost: string): string {
    try {
        const parsed = new URL(url);
        parsed.hostname = newHost;
        return parsed.toString();
    } catch { return url; }
}

const program = new Command();

program
    .name('gateops-init')
    .description('Initialize GateOps SDK')
    .version(require('../../package.json').version);

program
    .command('init', { isDefault: true })
    .description('Setup GateOps SDK')
    .option('--username <username>', 'GateOps username')
    .option('--api-key <key>', 'GateOps API key')
    .option('--force', 'Force full reinitialization')
    .option('--skip-verify', 'Skip credential verification')
    .option('--manual', 'Skip auto-inject')
    .action(async (options) => {
        console.log(chalk.cyan.bold('\n🚀 GateOps SDK\n'));

        const gateopsDir = getGateopsDir();
        const envPath = path.join(process.cwd(), '.env');
        const packageJsonPath = path.join(process.cwd(), 'package.json');
        const savedConfig = loadConfig();

        // ═══════════════════════════════════════════════════════════════
        // PHASE 1: CREDENTIALS
        // ═══════════════════════════════════════════════════════════════
        let username = options.username;
        let apiKey = options.apiKey;
        let credentialsFromEnv = false;

        if (fs.existsSync(envPath)) {
            const envContent = fs.readFileSync(envPath, 'utf-8');
            const usernameMatch = envContent.match(/GATEOPS_USERNAME=(.+)/);
            const apiKeyMatch = envContent.match(/GATEOPS_API_KEY=(.+)/);
            if (usernameMatch && apiKeyMatch) {
                username = usernameMatch[1].trim();
                apiKey = apiKeyMatch[1].trim();
                credentialsFromEnv = true;
            }
        }

        if (!username || !apiKey) {
            console.log(chalk.cyan.bold('━━━ Phase 1: Authentication ━━━\n'));
            console.log(chalk.gray(`Get credentials from: ${PANEL_FRONTEND_URL}\n`));

            const answers = await inquirer.prompt([
                { type: 'input', name: 'username', message: 'GateOps Username:', validate: (i) => i.length > 0 || 'Required' },
                { type: 'password', name: 'apiKey', message: 'API Key:', mask: '*', validate: (i) => i.length > 0 || 'Required' }
            ]);
            username = answers.username;
            apiKey = answers.apiKey;

            if (!options.skipVerify) {
                console.log(chalk.gray('\nVerifying...'));
                const result = await verifyCredentials(username, apiKey);
                if (!result.success) {
                    console.log(chalk.red(`\n✗ ${result.message}\n`));
                    process.exit(1);
                }
                console.log(chalk.green('✓ Credentials verified'));
            }
        } else {
            console.log(chalk.green('✓ Credentials found'));
        }

        // ═══════════════════════════════════════════════════════════════
        // PHASE 2: DATABASE
        // ═══════════════════════════════════════════════════════════════
        console.log(chalk.cyan.bold('\n━━━ Phase 2: Database Setup ━━━\n'));

        let dbConfig: DatabaseConfig | null = null;
        let connectionStringForPanel: string | null = null;
        const foundDatabases: FoundDatabase[] = [];

        // Ask if user wants production database
        const { wantProductionDb } = await inquirer.prompt([{
            type: 'confirm',
            name: 'wantProductionDb',
            message: 'Configure production database?',
            default: true
        }]);

        if (wantProductionDb) {
            // Scan .env for database URLs
            if (fs.existsSync(envPath)) {
                const envContent = fs.readFileSync(envPath, 'utf-8');
                const dbPatterns = [
                    'DATABASE_URL', 'DB_URL', 'POSTGRES_URL', 'POSTGRESQL_URL',
                    'MYSQL_URL', 'MYSQL_URI', 'MONGODB_URI', 'MONGODB_URL', 'MONGO_URL'
                ];

                // Helper to strip quotes from env values
                const stripQuotes = (val: string): string => {
                    val = val.trim();
                    if ((val.startsWith("'") && val.endsWith("'")) ||
                        (val.startsWith('"') && val.endsWith('"'))) {
                        return val.slice(1, -1);
                    }
                    return val;
                };

                for (const pattern of dbPatterns) {
                    const match = envContent.match(new RegExp(`^${pattern}=(.+)$`, 'm'));
                    if (match) {
                        const rawValue = stripQuotes(match[1]);
                        if (isValidDbUrl(rawValue)) {
                            foundDatabases.push({
                                envVar: pattern,
                                url: rawValue,
                                type: getDbType(rawValue),
                                preview: getUrlPreview(rawValue)
                            });
                        }
                    }
                }
            }

            if (foundDatabases.length > 1) {
                // Multiple databases found - prompt to choose
                console.log(chalk.yellow(`Found ${foundDatabases.length} database connections:\n`));
                foundDatabases.forEach((db, i) => {
                    console.log(chalk.white(`  ${i + 1}. ${db.envVar} (${db.type})`));
                    console.log(chalk.gray(`     ${db.preview}`));
                });
                console.log('');

                const { choice } = await inquirer.prompt([{
                    type: 'list',
                    name: 'choice',
                    message: 'Which database should GateOps use?',
                    choices: foundDatabases.map((db, i) => ({ name: `${db.envVar} (${db.type})`, value: i }))
                }]);

                const selected = foundDatabases[choice];
                connectionStringForPanel = selected.url;
                const parsed = parseDatabaseUrl(selected.url);
                if (parsed) dbConfig = parsed;
                console.log(chalk.green(`\n✓ Selected: ${selected.envVar}`));

            } else if (foundDatabases.length === 1) {
                // Single database found - auto-use
                const db = foundDatabases[0];
                connectionStringForPanel = db.url;
                const parsed = parseDatabaseUrl(db.url);
                if (parsed) dbConfig = parsed;
                console.log(chalk.green(`✓ Found: ${db.envVar} (${db.type})`));

            } else {
                // No database found - ask for URL
                console.log(chalk.yellow('No database connection found in .env'));
                const { dbUrl } = await inquirer.prompt([{
                    type: 'input',
                    name: 'dbUrl',
                    message: 'Paste connection URL:',
                    validate: (input) => {
                        if (!input) return 'Connection URL is required for production database';
                        if (!isValidDbUrl(input)) return 'Invalid database URL format';
                        return true;
                    }
                }]);

                connectionStringForPanel = dbUrl;
                const parsed = parseDatabaseUrl(dbUrl);
                if (parsed) dbConfig = parsed;
                console.log(chalk.green(`✓ Using ${getDbType(dbUrl)}`));
            }

            // Check if localhost - ask for external IP
            if (connectionStringForPanel && isLocalhostUrl(connectionStringForPanel)) {
                console.log(chalk.yellow('\n⚠ Panel cannot reach localhost databases.'));
                const { externalIp } = await inquirer.prompt([{
                    type: 'input',
                    name: 'externalIp',
                    message: 'Enter server external IP/hostname (or Enter to skip):',
                    default: ''
                }]);

                if (externalIp.trim()) {
                    connectionStringForPanel = replaceHostInUrl(connectionStringForPanel, externalIp.trim());
                    console.log(chalk.green(`✓ Using external host: ${externalIp}`));
                } else {
                    console.log(chalk.yellow('⚠ SDK will send data to Panel (fallback mode)'));
                    connectionStringForPanel = null; // Will use fallback
                }
            }

        } else {
            // SQLite local mode
            const sqlitePath = path.join(gateopsDir, 'data.sqlite');

            console.log(chalk.yellow('Using SQLite (local only)'));
            console.log(chalk.gray('Panel cannot access local SQLite files.\n'));

            const { serverIp } = await inquirer.prompt([{
                type: 'input',
                name: 'serverIp',
                message: 'Enter server IP for Panel access (or Enter to skip):',
                default: ''
            }]);

            if (serverIp.trim()) {
                // User provided server IP - they might run sqlite remotely somehow
                connectionStringForPanel = `sqlite://${serverIp.trim()}/${sqlitePath}`;
                console.log(chalk.green(`✓ Will try: ${serverIp}`));
            } else {
                console.log(chalk.yellow('⚠ SDK will send data to Panel (fallback mode)'));
            }

            dbConfig = { type: 'sqlite', path: sqlitePath };
        }

        // ═══════════════════════════════════════════════════════════════
        // PHASE 3: REGISTER WITH PANEL
        // ═══════════════════════════════════════════════════════════════
        console.log(chalk.cyan.bold('\n━━━ Phase 3: Register with Panel ━━━\n'));

        if (!fs.existsSync(gateopsDir)) fs.mkdirSync(gateopsDir, { recursive: true });

        // Initialize local database
        console.log(chalk.gray('Initializing local database...'));
        try {
            if (dbConfig!.type === 'sqlite' && dbConfig!.path) {
                process.env.GATEOPS_DB_PATH = dbConfig!.path;
            }
            await initializeDatabase(dbConfig!);
            console.log(chalk.green('✓ Local database ready'));
        } catch (error: any) {
            console.log(chalk.red(`✗ Database error: ${error.message}`));
            process.exit(1);
        }

        // Register connection string with Panel
        if (connectionStringForPanel) {
            console.log(chalk.gray('Registering with Panel...'));
            const result = await registerDatabase(connectionStringForPanel, username!, apiKey!);
            if (result.success) {
                console.log(chalk.green('✓ Connection string sent to Panel'));
                console.log(chalk.gray('  Panel will attempt to connect in background'));
            } else {
                console.log(chalk.yellow(`⚠ Could not register: ${result.message}`));
                console.log(chalk.gray('  SDK will send data to Panel (fallback)'));
            }
            saveConfig({ ...savedConfig, databaseUrl: connectionStringForPanel, sdkMode: 'pending' });
        } else {
            console.log(chalk.yellow('⚠ No connection string for Panel'));
            console.log(chalk.gray('  SDK will send data directly to Panel'));
            saveConfig({ ...savedConfig, sdkMode: 'sdk_sends_data' });
        }

        // ═══════════════════════════════════════════════════════════════
        // PHASE 4: ENDPOINT DISCOVERY
        // ═══════════════════════════════════════════════════════════════
        console.log(chalk.cyan.bold('\n━━━ Phase 4: Endpoint Discovery ━━━\n'));

        const endpoints = await scanProjectForEndpoints(process.cwd());
        await saveEndpointsFile(endpoints);

        if (endpoints.length > 0) {
            console.log(chalk.green(`✓ Found ${endpoints.length} endpoints`));
            console.log(chalk.green(`✓ Saved to .gateops/endpoints.json`));
            endpoints.slice(0, 8).forEach(ep => {
                console.log(chalk.gray(`  ${ep.method.padEnd(6)} ${ep.path}`));
            });
            if (endpoints.length > 8) {
                console.log(chalk.gray(`  ... and ${endpoints.length - 8} more`));
            }

            // Send endpoints (fire and forget)
            sendEndpoints(endpoints.map(ep => ({ ...ep, last_seen: new Date() })), username!, apiKey!)
                .then(() => { })
                .catch(() => { });
        } else {
            console.log(chalk.yellow('⚠ No endpoints found'));
        }

        // ═══════════════════════════════════════════════════════════════
        // PHASE 5: AUTO-INJECT
        // ═══════════════════════════════════════════════════════════════
        console.log(chalk.cyan.bold('\n━━━ Phase 5: Finalization ━━━\n'));

        // Save credentials to .env if needed
        if (!credentialsFromEnv) {
            const envLines = ['', '# GateOps', `GATEOPS_USERNAME=${username}`, `GATEOPS_API_KEY=${apiKey}`, 'GATEOPS_ENABLED=true', ''].join('\n');
            if (fs.existsSync(envPath)) {
                fs.appendFileSync(envPath, envLines);
            } else {
                fs.writeFileSync(envPath, envLines.trim() + '\n');
            }
            console.log(chalk.green('✓ Added credentials to .env'));
        }

        // Add .gateops to .gitignore
        const gitignorePath = path.join(process.cwd(), '.gitignore');
        if (fs.existsSync(gitignorePath)) {
            const content = fs.readFileSync(gitignorePath, 'utf-8');
            if (!content.includes('.gateops')) {
                fs.appendFileSync(gitignorePath, '\n# GateOps\n.gateops/\n');
                console.log(chalk.green('✓ Added .gateops to .gitignore'));
            }
        }

        // Auto-inject - with Docker detection
        if (!options.manual) {
            // Helper to find file in root or direct subdirectories
            const findFile = (filename: string): string | null => {
                const rootPath = path.join(process.cwd(), filename);
                if (fs.existsSync(rootPath)) return rootPath;

                const subdirs = fs.readdirSync(process.cwd())
                    .filter(d => fs.statSync(path.join(process.cwd(), d)).isDirectory()
                        && d !== 'node_modules' && d !== '.git' && d !== 'dist');

                for (const dir of subdirs) {
                    const subPath = path.join(process.cwd(), dir, filename);
                    if (fs.existsSync(subPath)) return subPath;
                }
                return null;
            };

            const dockerfilePath = findFile('Dockerfile');
            const dockerComposePath = findFile('docker-compose.yml') || findFile('docker-compose.yaml');
            const hasDockerfile = !!dockerfilePath;
            const hasDockerCompose = !!dockerComposePath;

            if (hasDockerfile || hasDockerCompose) {
                // Docker detected
                console.log(chalk.yellow('🐳 Docker detected!\n'));
                if (dockerfilePath) console.log(chalk.gray(`  Found: ${path.relative(process.cwd(), dockerfilePath)}`));
                if (dockerComposePath) console.log(chalk.gray(`  Found: ${path.relative(process.cwd(), dockerComposePath)}`));

                const dockerChoices = [];

                // docker-compose is always first and recommended when available
                if (hasDockerCompose) {
                    dockerChoices.push({
                        name: 'Add NODE_OPTIONS to docker-compose.yml (Recommended)',
                        value: 'docker-compose'
                    });
                }

                // Dockerfile is second (or first if no docker-compose)
                if (hasDockerfile) {
                    const isRecommended = !hasDockerCompose; // Only mark as recommended if no docker-compose
                    dockerChoices.push({
                        name: isRecommended
                            ? 'Modify Dockerfile (Recommended)'
                            : 'Modify Dockerfile CMD',
                        value: 'dockerfile'
                    });
                }

                dockerChoices.push({
                    name: 'Modify package.json scripts',
                    value: 'package-json'
                });
                dockerChoices.push({
                    name: 'Show manual instructions',
                    value: 'manual'
                });

                const { dockerMethod } = await inquirer.prompt([{
                    type: 'list',
                    name: 'dockerMethod',
                    message: 'How would you like to enable GateOps?',
                    choices: dockerChoices
                }]);

                if (dockerMethod === 'docker-compose' && dockerComposePath) {
                    const injected = await injectIntoDockerCompose(dockerComposePath);
                    if (injected) {
                        console.log(chalk.green('✓ Updated docker-compose.yml'));
                    } else {
                        console.log(chalk.yellow('⚠ Could not update docker-compose.yml'));
                        showManualDockerInstructions();
                    }
                } else if (dockerMethod === 'dockerfile' && dockerfilePath) {
                    const injected = await injectIntoDockerfile(dockerfilePath);
                    if (injected) {
                        console.log(chalk.green('✓ Updated Dockerfile'));
                    } else {
                        console.log(chalk.yellow('⚠ Could not update Dockerfile'));
                        showManualDockerInstructions();
                    }
                } else if (dockerMethod === 'package-json' && fs.existsSync(packageJsonPath)) {
                    await injectIntoPackageJson(packageJsonPath);
                } else {
                    showManualDockerInstructions();
                }
            } else if (fs.existsSync(packageJsonPath)) {
                // No Docker - regular package.json injection
                const injected = await injectIntoPackageJson(packageJsonPath);
                if (!injected) {
                    console.log(chalk.gray('  Add manually: node -r gateops-core/register app.js'));
                }
            }
        }

        saveConfig({ ...savedConfig, username, lastSync: new Date().toISOString() });

        console.log(chalk.cyan.bold('\n✨ GateOps initialized!\n'));
        console.log(chalk.gray('View logs at:'));
        console.log(chalk.blue(`${PANEL_FRONTEND_URL}\n`));

        process.exit(0);
    });

// ═══════════════════════════════════════════════════════════════════════════
// AUTO-INJECT
// ═══════════════════════════════════════════════════════════════════════════

async function injectIntoPackageJson(packageJsonPath: string): Promise<boolean> {
    try {
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
        if (!packageJson.scripts) return false;

        // Detect monorepo
        const isMonorepo = packageJson.workspaces ||
            Object.values(packageJson.scripts || {}).some((s: any) =>
                s.includes('concurrently') || s.includes('--workspace=') || s.includes('lerna')
            );

        if (isMonorepo) {
            // Look for backend workspace
            const workspaces = packageJson.workspaces || [];
            const backendWorkspace = workspaces.find((w: string) => w.includes('backend') || w.includes('server')) || 'backend';
            // Use directory of current package.json as base
            const baseDir = path.dirname(packageJsonPath);
            const backendPkgPath = path.join(baseDir, backendWorkspace, 'package.json');

            if (fs.existsSync(backendPkgPath)) {
                console.log(chalk.gray(`  Monorepo detected, injecting into ${backendWorkspace}/package.json...`));
                return await injectIntoPackageJson(backendPkgPath);
            } else {
                console.log(chalk.yellow(`  Monorepo detected! Add to ${backendWorkspace}/package.json:`));
                console.log(chalk.white('    NODE_OPTIONS="-r gateops-core/register" npm run dev'));
                return false;
            }
        }

        let modified = false;
        for (const name of ['start', 'dev', 'serve', 'develop', 'server', 'start:dev']) {
            const script = packageJson.scripts[name];
            if (!script || script.includes('gateops-core/register')) continue;

            let newScript = script;
            // Handle various script types
            if (/^node\s+/.test(script)) {
                newScript = script.replace(/^node\s+/, 'node -r gateops-core/register ');
                modified = true;
            }
            else if (/^nodemon\s+/.test(script)) {
                newScript = script.replace(/^nodemon\s+/, 'nodemon -r gateops-core/register ');
                modified = true;
            }
            else if (/^ts-node\s+/.test(script)) {
                newScript = script.replace(/^ts-node\s+/, 'ts-node -r gateops-core/register ');
                modified = true;
            }
            else if (/^tsx\s+/.test(script)) {
                newScript = script.replace(/^tsx\s+/, 'tsx -r gateops-core/register ');
                modified = true;
            }
            else if (/^npx\s+tsx?\s+/.test(script)) {
                newScript = script.replace(/^npx\s+(tsx?)\s+/, 'npx $1 -r gateops-core/register ');
                modified = true;
            }

            if (newScript !== script) {
                packageJson.scripts[name] = newScript;
                console.log(chalk.gray(`  ${name}: ${script} → ${newScript}`));
            }
        }

        if (modified) {
            fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2) + '\n');
            const relativePath = path.relative(process.cwd(), packageJsonPath);
            console.log(chalk.green(`✓ Updated ${relativePath}`));
            return true;
        }
        return false;
    } catch { return false; }
}

// ═══════════════════════════════════════════════════════════════════════════
// DOCKER INJECTION
// ═══════════════════════════════════════════════════════════════════════════

async function injectIntoDockerCompose(composePath: string): Promise<boolean> {
    try {
        let content = fs.readFileSync(composePath, 'utf-8');

        // Check if already has GateOps
        if (content.includes('gateops-core/register')) {
            console.log(chalk.gray('  Already configured in docker-compose.yml'));
            return true;
        }

        // Find backend/api/server service and add NODE_OPTIONS
        // This is a simple approach - look for services with common backend names
        const servicePatterns = ['backend:', 'api:', 'server:', 'app:', 'web:'];
        let found = false;

        for (const pattern of servicePatterns) {
            if (content.includes(pattern)) {
                // Find the service and its environment section
                const serviceIndex = content.indexOf(pattern);
                const serviceSection = content.substring(serviceIndex);

                // Check if environment section exists
                if (serviceSection.includes('environment:')) {
                    // Add to existing environment
                    const envMatch = serviceSection.match(/environment:\s*\n/);
                    if (envMatch) {
                        const insertPos = serviceIndex + serviceSection.indexOf('environment:') + envMatch[0].length;
                        const indent = '      '; // Standard docker-compose indent
                        content = content.slice(0, insertPos) +
                            `${indent}- NODE_OPTIONS=-r gateops-core/register\n` +
                            content.slice(insertPos);
                        found = true;
                        break;
                    }
                }
            }
        }

        if (!found) {
            // Couldn't find a good place to inject
            return false;
        }

        fs.writeFileSync(composePath, content);
        return true;
    } catch {
        return false;
    }
}

async function injectIntoDockerfile(dockerfilePath: string): Promise<boolean> {
    try {
        let content = fs.readFileSync(dockerfilePath, 'utf-8');

        // Check if already has GateOps
        if (content.includes('gateops-core/register')) {
            console.log(chalk.gray('  Already configured in Dockerfile'));
            return true;
        }

        // Pattern 1: CMD ["node", "file.js"] or CMD ["node", "dist/main.js"]
        const cmdNodeMatch = content.match(/^CMD\s+\["node",\s*"([^"]+)"\]/m);
        if (cmdNodeMatch) {
            const originalCmd = cmdNodeMatch[0];
            const entryFile = cmdNodeMatch[1];
            const newCmd = `CMD ["node", "-r", "gateops-core/register", "${entryFile}"]`;
            content = content.replace(originalCmd, newCmd);
            fs.writeFileSync(dockerfilePath, content);
            console.log(chalk.gray(`  ${originalCmd} → ${newCmd}`));
            return true;
        }

        // Pattern 2: CMD node dist/main.js (shell form)
        const shellCmdMatch = content.match(/^CMD\s+node\s+(.+)$/m);
        if (shellCmdMatch) {
            const originalCmd = shellCmdMatch[0];
            const args = shellCmdMatch[1];
            const newCmd = `CMD node -r gateops-core/register ${args}`;
            content = content.replace(originalCmd, newCmd);
            fs.writeFileSync(dockerfilePath, content);
            console.log(chalk.gray(`  ${originalCmd} → ${newCmd}`));
            return true;
        }

        // Pattern 3: CMD ["npm", "start"] or CMD ["npm", "run", "start"]
        // For npm/yarn, we add ENV NODE_OPTIONS before CMD
        const cmdNpmMatch = content.match(/^CMD\s+\["(npm|yarn)".*\]/m);
        if (cmdNpmMatch) {
            const cmdLine = cmdNpmMatch[0];
            const envLine = 'ENV NODE_OPTIONS="-r gateops-core/register"';
            // Insert ENV before CMD
            content = content.replace(cmdLine, `${envLine}\n${cmdLine}`);
            fs.writeFileSync(dockerfilePath, content);
            console.log(chalk.gray(`  Added: ${envLine}`));
            return true;
        }

        // Pattern 4: If there's a CMD but we couldn't match it, try adding ENV at the end
        if (content.includes('CMD ')) {
            // Find last FROM (for multi-stage) or start
            const lastFromIndex = content.lastIndexOf('FROM ');
            const insertIndex = lastFromIndex > 0 ? content.indexOf('\n', lastFromIndex) + 1 : 0;

            // Find CMD after last FROM
            const afterFrom = content.substring(lastFromIndex > 0 ? lastFromIndex : 0);
            if (afterFrom.includes('CMD ')) {
                // Add ENV before the CMD
                const envLine = 'ENV NODE_OPTIONS="-r gateops-core/register"\n';
                const cmdIndex = content.indexOf('CMD ', lastFromIndex > 0 ? lastFromIndex : 0);
                content = content.slice(0, cmdIndex) + envLine + content.slice(cmdIndex);
                fs.writeFileSync(dockerfilePath, content);
                console.log(chalk.gray('  Added ENV NODE_OPTIONS before CMD'));
                return true;
            }
        }

        return false;
    } catch (err) {
        console.log(chalk.gray(`  Error: ${err}`));
        return false;
    }
}

function showManualDockerInstructions(): void {
    console.log(chalk.cyan('\n📋 Manual Docker Setup:\n'));

    console.log(chalk.white('Option 1: docker-compose.yml (Recommended)'));
    console.log(chalk.gray('  Add to your service environment section:'));
    console.log(chalk.green('    environment:'));
    console.log(chalk.green('      - NODE_OPTIONS=-r gateops-core/register'));

    console.log(chalk.white('\nOption 2: Dockerfile'));
    console.log(chalk.gray('  Change your CMD from:'));
    console.log(chalk.red('    CMD ["node", "dist/main.js"]'));
    console.log(chalk.gray('  To:'));
    console.log(chalk.green('    CMD ["node", "-r", "gateops-core/register", "dist/main.js"]'));

    console.log(chalk.white('\nOption 3: Environment Variable'));
    console.log(chalk.gray('  Set before running:'));
    console.log(chalk.green('    NODE_OPTIONS="-r gateops-core/register" docker-compose up'));
    console.log('');
}

// ═══════════════════════════════════════════════════════════════════════════
// ENDPOINT SCANNING
// ═══════════════════════════════════════════════════════════════════════════

interface DiscoveredEndpoint { path: string; method: string; file?: string; }

async function saveEndpointsFile(endpoints: DiscoveredEndpoint[]): Promise<void> {
    const gateopsDir = getGateopsDir();
    if (!fs.existsSync(gateopsDir)) fs.mkdirSync(gateopsDir, { recursive: true });
    fs.writeFileSync(getEndpointsPath(), JSON.stringify({
        endpoints,
        count: endpoints.length,
        lastScan: new Date().toISOString()
    }, null, 2));
}

async function scanProjectForEndpoints(projectDir: string): Promise<DiscoveredEndpoint[]> {
    const endpoints: DiscoveredEndpoint[] = [];
    const routePatterns = [
        /(?:app|router)\.(get|post|put|patch|delete|options|head)\s*\(\s*['"`]([^'"`]+)['"`]/gi,
        /\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`]/gi
    ];
    const dirsToScan = ['src', 'routes', 'api', 'controllers', 'app', 'server', 'backend', '.'];

    for (const dir of dirsToScan) {
        const fullDir = path.join(projectDir, dir);
        if (!fs.existsSync(fullDir)) continue;
        try { await scanDirectory(fullDir, routePatterns, endpoints, projectDir); } catch { }
    }

    const seen = new Set<string>();
    return endpoints.filter(ep => {
        const key = `${ep.method}:${ep.path}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

async function scanDirectory(dir: string, patterns: RegExp[], endpoints: DiscoveredEndpoint[], projectDir: string): Promise<void> {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build') continue;
        if (entry.isDirectory()) { await scanDirectory(fullPath, patterns, endpoints, projectDir); }
        else if (entry.isFile() && /\.(js|ts|mjs|cjs)$/.test(entry.name) && !entry.name.includes('.d.ts')) {
            try {
                const content = fs.readFileSync(fullPath, 'utf-8');
                const relativePath = path.relative(projectDir, fullPath);
                for (const pattern of patterns) {
                    pattern.lastIndex = 0;
                    let match;
                    while ((match = pattern.exec(content)) !== null) {
                        if (match[1] && match[2]) {
                            endpoints.push({
                                method: match[1].toUpperCase(),
                                path: match[2].replace(/:(\w+)/g, '{$1}'),
                                file: relativePath
                            });
                        }
                    }
                }
            } catch { }
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// STATUS COMMAND
// ═══════════════════════════════════════════════════════════════════════════

program.command('status').description('Check SDK status').action(async () => {
    console.log(chalk.cyan.bold('\n📊 GateOps Status\n'));
    const config = loadConfig();
    if (!fs.existsSync(getGateopsDir())) {
        console.log(chalk.yellow('⚠ Not initialized\n'));
        process.exit(0);
    }
    console.log(chalk.green('✓ Initialized'));
    if (config.sdkMode) console.log(chalk.gray(`  Mode: ${config.sdkMode}`));
    if (config.lastSync) console.log(chalk.gray(`  Last sync: ${new Date(config.lastSync).toLocaleString()}`));
    if (config.databaseType) console.log(chalk.gray(`  Database: ${config.databaseType}`));

    const endpointsPath = getEndpointsPath();
    if (fs.existsSync(endpointsPath)) {
        try {
            const data = JSON.parse(fs.readFileSync(endpointsPath, 'utf-8'));
            console.log(chalk.gray(`  Endpoints: ${data.count}`));
        } catch { }
    }
    console.log('');
    process.exit(0);
});

program.parse();
