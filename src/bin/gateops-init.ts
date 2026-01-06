#!/usr/bin/env node

/**
 * GateOps SDK Initialization CLI - Production Ready v0.3.3
 */

import { Command } from 'commander';
import inquirer from 'inquirer';
import chalk from 'chalk';
import * as fs from 'fs';
import * as path from 'path';
import { verifyCredentials, sendEndpoints } from '../sync';
import { getAdapter, getAdapterTypeName, parseDatabaseUrl, initializeDatabase } from '../db';
import { DatabaseConfig } from '../db/types';
import { SDK_DEFAULTS, PANEL_BASE_URL } from '../config';

const PANEL_FRONTEND_URL = PANEL_BASE_URL.replace('/api', '').replace(':4000', ':3000');

const getGateopsDir = () => path.join(process.cwd(), '.gateops');
const getConfigPath = () => path.join(getGateopsDir(), 'config.json');
const getEndpointsPath = () => path.join(getGateopsDir(), 'endpoints.json');

interface GateOpsConfig {
    username?: string;
    databaseUrl?: string;
    databaseType?: string;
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
        try {
            return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        } catch {
            return {};
        }
    }
    return {};
}

function saveConfig(config: GateOpsConfig): void {
    const gateopsDir = getGateopsDir();
    if (!fs.existsSync(gateopsDir)) {
        fs.mkdirSync(gateopsDir, { recursive: true });
    }
    fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2));
}

function isValidDbUrl(url: string): boolean {
    if (!url) return false;
    const placeholders = ['your-', 'your_', 'example', 'placeholder', 'changeme', '<', '>', 'xxx', 'TODO', 'FIXME'];
    const lowerUrl = url.toLowerCase();
    for (const p of placeholders) {
        if (lowerUrl.includes(p.toLowerCase())) return false;
    }
    if (!url.match(/^(postgres|postgresql|mysql|mongodb|mongodb\+srv|sqlite):\/\//)) return false;
    return true;
}

function getUrlPreview(url: string): string {
    try {
        const parsed = new URL(url);
        if (parsed.password) parsed.password = '****';
        return parsed.toString().substring(0, 60) + (url.length > 60 ? '...' : '');
    } catch {
        return url.substring(0, 60) + (url.length > 60 ? '...' : '');
    }
}

function getDbType(url: string): string {
    if (url.startsWith('mongodb')) return 'MongoDB';
    if (url.startsWith('postgres')) return 'PostgreSQL';
    if (url.startsWith('mysql')) return 'MySQL';
    if (url.startsWith('sqlite')) return 'SQLite';
    return 'Unknown';
}

const program = new Command();

program
    .name('gateops-init')
    .description('Initialize GateOps SDK in your Express project')
    .version(require('../../package.json').version);

program
    .command('init', { isDefault: true })
    .description('Setup GateOps SDK')
    .option('--username <username>', 'GateOps username')
    .option('--api-key <key>', 'GateOps API key')
    .option('--force', 'Force full reinitialization')
    .option('--skip-verify', 'Skip credential verification')
    .option('--manual', 'Skip auto-inject (manual middleware setup)')
    .action(async (options) => {
        console.log(chalk.cyan.bold('\n🚀 GateOps SDK\n'));

        const gateopsDir = getGateopsDir();
        const envPath = path.join(process.cwd(), '.env');
        const packageJsonPath = path.join(process.cwd(), 'package.json');
        const savedConfig = loadConfig();

        // STEP 1: CHECK FOR CREDENTIALS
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

        // STEP 2: CHECK FOR DATABASE
        let dbConfig: DatabaseConfig | null = null;
        let databaseSource = '';
        const foundDatabases: FoundDatabase[] = [];

        // Priority 1: GATEOPS_DATABASE_URL env var
        const explicitDbUrl = process.env.GATEOPS_DATABASE_URL;
        if (explicitDbUrl && isValidDbUrl(explicitDbUrl)) {
            const parsed = parseDatabaseUrl(explicitDbUrl);
            if (parsed) {
                dbConfig = parsed;
                databaseSource = 'GATEOPS_DATABASE_URL';
            }
        }

        // Priority 2: Saved config
        if (!dbConfig && savedConfig.databaseUrl && isValidDbUrl(savedConfig.databaseUrl)) {
            const parsed = parseDatabaseUrl(savedConfig.databaseUrl);
            if (parsed) {
                dbConfig = parsed;
                databaseSource = 'saved config';
            }
        }

        // Priority 3: Scan .env for ALL database URLs
        if (!dbConfig && fs.existsSync(envPath)) {
            const envContent = fs.readFileSync(envPath, 'utf-8');
            const dbPatterns = [
                'GATEOPS_DATABASE_URL', 'DATABASE_URL', 'DB_URL',
                'POSTGRES_URL', 'POSTGRESQL_URL', 'PG_CONNECTION_STRING',
                'MYSQL_URL', 'MYSQL_URI', 'MONGODB_URI', 'MONGODB_URL', 'MONGO_URL'
            ];
            for (const pattern of dbPatterns) {
                const match = envContent.match(new RegExp(`^${pattern}=(.+)$`, 'm'));
                if (match) {
                    const url = match[1].trim();
                    if (isValidDbUrl(url)) {
                        foundDatabases.push({
                            envVar: pattern,
                            url: url,
                            type: getDbType(url),
                            preview: getUrlPreview(url)
                        });
                    }
                }
            }
        }

        // Priority 4: SQLite - but ask if user wants real DB
        const sqlitePath = path.join(gateopsDir, 'data.sqlite');
        const hasSqliteFromPreviousInit = fs.existsSync(sqlitePath) && !dbConfig && foundDatabases.length === 0;

        if (hasSqliteFromPreviousInit && !options.force) {
            console.log(chalk.yellow('\n⚠ Currently using SQLite (local database)'));
            const { wantRealDb } = await inquirer.prompt([{
                type: 'confirm',
                name: 'wantRealDb',
                message: 'Would you like to configure a production database instead?',
                default: false
            }]);

            if (!wantRealDb) {
                dbConfig = { type: 'sqlite', path: sqlitePath };
                databaseSource = 'SQLite (local)';
            }
        } else if (!dbConfig && foundDatabases.length === 0 && fs.existsSync(sqlitePath)) {
            dbConfig = { type: 'sqlite', path: sqlitePath };
            databaseSource = 'existing SQLite';
        }

        // DETERMINE WHAT TO DO
        const hasCredentials = !!(username && apiKey);
        const hasDatabase = !!dbConfig;
        const needsDbSelection = foundDatabases.length > 1 && !dbConfig;
        const needsSingleDb = foundDatabases.length === 1 && !dbConfig;

        if (needsSingleDb) {
            const db = foundDatabases[0];
            const parsed = parseDatabaseUrl(db.url);
            if (parsed) {
                dbConfig = parsed;
                databaseSource = db.envVar;
                saveConfig({ ...savedConfig, databaseUrl: db.url, databaseType: db.type });
            }
        }

        // QUICK PATH: Everything exists, just rescan endpoints
        if (hasCredentials && dbConfig && !options.force && !needsDbSelection) {
            console.log(chalk.green('✓ Credentials found'));
            console.log(chalk.green(`✓ Database: ${databaseSource} (${dbConfig.type})`));
            console.log(chalk.cyan.bold('\n━━━ Scanning Endpoints ━━━\n'));

            try {
                await initializeDatabase(dbConfig);
                console.log(chalk.green(`✓ Connected to ${getAdapterTypeName()}`));
            } catch (error: any) {
                console.log(chalk.red(`✗ Database error: ${error.message}`));
                console.log(chalk.yellow('Run `npx gateops-init --force` to reconfigure\n'));
                process.exit(1);
            }

            const endpoints = await scanProjectForEndpoints(process.cwd());
            await saveEndpointsFile(endpoints);

            if (endpoints.length > 0) {
                console.log(chalk.green(`✓ Found ${endpoints.length} endpoints`));
                console.log(chalk.green(`✓ Saved to .gateops/endpoints.json`));
                endpoints.slice(0, 5).forEach(ep => {
                    console.log(chalk.gray(`  ${ep.method.padEnd(6)} ${ep.path}`));
                });
                if (endpoints.length > 5) {
                    console.log(chalk.gray(`  ... and ${endpoints.length - 5} more`));
                }

                // Non-blocking sync
                console.log(chalk.gray('Syncing to Panel...'));
                sendEndpoints(endpoints.map(ep => ({ ...ep, last_seen: new Date() })), username!, apiKey!)
                    .then(() => console.log(chalk.green('✓ Panel sync complete')))
                    .catch((err: any) => console.log(chalk.yellow(`⚠ Panel sync: ${err.message || 'Will retry'}`)));
            } else {
                console.log(chalk.yellow('⚠ No endpoints found'));
            }

            saveConfig({ ...savedConfig, lastSync: new Date().toISOString() });
            console.log(chalk.cyan.bold('\n✨ Done!\n'));
            return;
        }

        // FULL SETUP MODE
        // PHASE 1: Authentication
        if (!hasCredentials) {
            console.log(chalk.cyan.bold('━━━ Phase 1: Authentication ━━━\n'));
            console.log(chalk.gray(`Get your credentials from: ${PANEL_FRONTEND_URL}\n`));

            const answers = await inquirer.prompt([
                { type: 'input', name: 'username', message: 'Enter your GateOps Username:', validate: (i) => i.length > 0 || 'Required' },
                { type: 'password', name: 'apiKey', message: 'Enter your API Key:', mask: '*', validate: (i) => i.length > 0 || 'Required' }
            ]);
            username = answers.username;
            apiKey = answers.apiKey;

            if (!options.skipVerify) {
                console.log(chalk.gray('\nVerifying credentials...'));
                const verification = await verifyCredentials(username, apiKey);
                if (!verification.success) {
                    console.log(chalk.red(`\n✗ Verification failed: ${verification.message}\n`));
                    process.exit(1);
                }
                console.log(chalk.green('✓ Credentials verified'));
            }
        } else {
            console.log(chalk.green('✓ Using existing credentials'));
        }

        // PHASE 2: Database Setup
        if (!dbConfig || needsDbSelection) {
            console.log(chalk.cyan.bold('\n━━━ Phase 2: Database Setup ━━━\n'));

            if (needsDbSelection) {
                console.log(chalk.yellow(`Found ${foundDatabases.length} database connections:\n`));
                foundDatabases.forEach((db, i) => {
                    console.log(chalk.white(`  ${i + 1}. ${db.envVar} (${db.type})`));
                    console.log(chalk.gray(`     ${db.preview}`));
                });
                console.log('');

                const { choice } = await inquirer.prompt([{
                    type: 'list', name: 'choice', message: 'Which database should GateOps use?',
                    choices: foundDatabases.map((db, i) => ({ name: `${db.envVar} (${db.type})`, value: i }))
                }]);

                const selected = foundDatabases[choice];
                const parsed = parseDatabaseUrl(selected.url);
                if (parsed) {
                    dbConfig = parsed;
                    saveConfig({ ...savedConfig, databaseUrl: selected.url, databaseType: selected.type });
                    console.log(chalk.green(`\n✓ Selected: ${selected.envVar}`));
                }
            } else if (!dbConfig) {
                console.log(chalk.yellow('No database connection found in .env'));
                const { dbUrl } = await inquirer.prompt([{
                    type: 'input', name: 'dbUrl', message: 'Paste your database connection URL (or Enter for SQLite):', default: ''
                }]);

                if (dbUrl.trim() && isValidDbUrl(dbUrl.trim())) {
                    const parsed = parseDatabaseUrl(dbUrl.trim());
                    if (parsed) {
                        dbConfig = parsed;
                        saveConfig({ ...savedConfig, databaseUrl: dbUrl.trim(), databaseType: getDbType(dbUrl) });
                        console.log(chalk.green(`✓ Using ${getDbType(dbUrl)}`));
                    }
                }

                if (!dbConfig) {
                    const { useSqlite } = await inquirer.prompt([{
                        type: 'confirm', name: 'useSqlite', message: 'Use SQLite as local database?', default: true
                    }]);
                    if (useSqlite) {
                        dbConfig = { type: 'sqlite', path: sqlitePath };
                        console.log(chalk.green('✓ Using SQLite'));
                    } else {
                        console.log(chalk.red('\n✗ No database configured. Setup cancelled.\n'));
                        process.exit(1);
                    }
                }
            }
        } else {
            console.log(chalk.green(`✓ Using database: ${databaseSource}`));
        }

        // Create .gateops directory
        if (!fs.existsSync(gateopsDir)) {
            fs.mkdirSync(gateopsDir, { recursive: true });
        }

        // Verify database
        console.log(chalk.gray('\nVerifying database connection...'));
        try {
            if (dbConfig!.type === 'sqlite' && dbConfig!.path) {
                process.env.GATEOPS_DB_PATH = dbConfig!.path;
            }
            await initializeDatabase(dbConfig!);
            console.log(chalk.green(`✓ Connected to ${getAdapterTypeName()}`));
        } catch (error: any) {
            console.log(chalk.red(`\n✗ Database error: ${error.message}`));
            process.exit(1);
        }

        // PHASE 3: Endpoint Discovery
        console.log(chalk.cyan.bold('\n━━━ Phase 3: Endpoint Discovery ━━━\n'));
        console.log(chalk.gray('Scanning project...'));

        const endpoints = await scanProjectForEndpoints(process.cwd());
        await saveEndpointsFile(endpoints);

        if (endpoints.length > 0) {
            console.log(chalk.green(`✓ Found ${endpoints.length} endpoints`));
            console.log(chalk.green(`✓ Saved to .gateops/endpoints.json`));
            endpoints.slice(0, 10).forEach(ep => {
                console.log(chalk.gray(`  ${ep.method.padEnd(6)} ${ep.path}`));
            });
            if (endpoints.length > 10) {
                console.log(chalk.gray(`  ... and ${endpoints.length - 10} more`));
            }

            // Non-blocking sync
            console.log(chalk.gray('Syncing to Panel...'));
            sendEndpoints(endpoints.map(ep => ({ ...ep, last_seen: new Date() })), username!, apiKey!)
                .then(() => console.log(chalk.green('✓ Panel sync complete')))
                .catch((err: any) => console.log(chalk.yellow(`⚠ Panel sync: ${err.message || 'Will retry'}`)));
        } else {
            console.log(chalk.yellow('⚠ No endpoints found'));
        }

        // FINALIZATION
        console.log(chalk.cyan.bold('\n━━━ Finalization ━━━\n'));

        if (!credentialsFromEnv) {
            const envLines = ['', '# GateOps Configuration', `GATEOPS_USERNAME=${username}`, `GATEOPS_API_KEY=${apiKey}`, 'GATEOPS_ENABLED=true', ''].join('\n');
            if (fs.existsSync(envPath)) {
                fs.appendFileSync(envPath, envLines);
            } else {
                fs.writeFileSync(envPath, envLines.trim() + '\n');
            }
            console.log(chalk.green('✓ Added credentials to .env'));
        }

        const gitignorePath = path.join(process.cwd(), '.gitignore');
        if (fs.existsSync(gitignorePath)) {
            const content = fs.readFileSync(gitignorePath, 'utf-8');
            if (!content.includes('.gateops')) {
                fs.appendFileSync(gitignorePath, '\n# GateOps\n.gateops/\n');
                console.log(chalk.green('✓ Added .gateops to .gitignore'));
            }
        }

        // Zero-config auto-injection
        if (!options.manual && fs.existsSync(packageJsonPath)) {
            const { autoInject } = await inquirer.prompt([{
                type: 'confirm', name: 'autoInject', message: 'Enable zero-config mode? (auto-inject middleware)', default: true
            }]);
            if (autoInject) {
                const injected = await injectIntoPackageJson(packageJsonPath);
                if (!injected) {
                    console.log(chalk.gray('  Add manually: node -r gateops-core/register app.js'));
                }
            }
        }

        saveConfig({ ...savedConfig, username, lastSync: new Date().toISOString() });
        console.log(chalk.cyan.bold('\n✨ GateOps initialized!\n'));
        console.log(chalk.gray('View your logs at:'));
        console.log(chalk.blue(`${PANEL_FRONTEND_URL}\n`));
    });

async function injectIntoPackageJson(packageJsonPath: string): Promise<boolean> {
    try {
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
        if (!packageJson.scripts) return false;

        const isMonorepo = packageJson.workspaces || Object.values(packageJson.scripts || {}).some((s: any) =>
            s.includes('concurrently') || s.includes('--workspace=') || s.includes('lerna'));

        if (isMonorepo) {
            console.log(chalk.yellow('  Monorepo detected! For workspaces:'));
            console.log(chalk.gray('  Add to your backend workspace package.json:'));
            console.log(chalk.white('    "dev": "node -r gateops-core/register ..."'));
            console.log(chalk.gray('  Or use NODE_OPTIONS:'));
            console.log(chalk.white('    NODE_OPTIONS="-r gateops-core/register" npm run dev'));
            return false;
        }

        let modified = false;
        for (const name of ['start', 'dev', 'serve', 'develop', 'server', 'start:dev', 'start:prod']) {
            const script = packageJson.scripts[name];
            if (!script || script.includes('gateops-core/register')) continue;

            let newScript = script;
            if (/^node\s+/.test(script)) { newScript = script.replace(/^node\s+/, 'node -r gateops-core/register '); modified = true; }
            else if (/^nodemon\s+/.test(script)) { newScript = script.replace(/^nodemon\s+/, 'nodemon -r gateops-core/register '); modified = true; }
            else if (/^ts-node\s+/.test(script)) { newScript = script.replace(/^ts-node\s+/, 'ts-node -r gateops-core/register '); modified = true; }
            else if (/^tsx\s+/.test(script)) { newScript = script.replace(/^tsx\s+/, 'tsx -r gateops-core/register '); modified = true; }
            else if (/^npx\s+tsx?\s+/.test(script)) { newScript = script.replace(/^npx\s+(tsx?)\s+/, 'npx $1 -r gateops-core/register '); modified = true; }

            if (newScript !== script) {
                packageJson.scripts[name] = newScript;
                console.log(chalk.gray(`  ${name}: ${script} → ${newScript}`));
            }
        }

        if (modified) {
            fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2) + '\n');
            console.log(chalk.green('✓ Updated package.json'));
            return true;
        }
        return false;
    } catch { return false; }
}

interface DiscoveredEndpoint { path: string; method: string; file?: string; }

async function saveEndpointsFile(endpoints: DiscoveredEndpoint[]): Promise<void> {
    const gateopsDir = getGateopsDir();
    if (!fs.existsSync(gateopsDir)) fs.mkdirSync(gateopsDir, { recursive: true });
    fs.writeFileSync(getEndpointsPath(), JSON.stringify({ endpoints, count: endpoints.length, lastScan: new Date().toISOString() }, null, 2));
}

async function scanProjectForEndpoints(projectDir: string): Promise<DiscoveredEndpoint[]> {
    const endpoints: DiscoveredEndpoint[] = [];
    const routePatterns = [
        /(?:app|router)\.(get|post|put|patch|delete|options|head)\s*\(\s*['"`]([^'"`]+)['"`]/gi,
        /\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`]/gi
    ];
    const dirsToScan = ['src', 'routes', 'api', 'controllers', 'app', 'server', 'backend', 'frontend', '.'];

    for (const dir of dirsToScan) {
        const fullDir = path.join(projectDir, dir);
        if (!fs.existsSync(fullDir)) continue;
        try { await scanDirectory(fullDir, routePatterns, endpoints, projectDir); } catch { }
    }

    const seen = new Set<string>();
    return endpoints.filter(ep => { const key = `${ep.method}:${ep.path}`; if (seen.has(key)) return false; seen.add(key); return true; });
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
                            endpoints.push({ method: match[1].toUpperCase(), path: match[2].replace(/:(\w+)/g, '{$1}'), file: relativePath });
                        }
                    }
                }
            } catch { }
        }
    }
}

program.command('status').description('Check GateOps status').action(async () => {
    console.log(chalk.cyan.bold('\n📊 GateOps Status\n'));
    const gateopsDir = getGateopsDir();
    if (!fs.existsSync(gateopsDir)) { console.log(chalk.yellow('⚠ Not initialized\n')); return; }
    console.log(chalk.green('✓ Initialized'));
    const config = loadConfig();
    if (config.lastSync) console.log(chalk.gray(`  Last sync: ${new Date(config.lastSync).toLocaleString()}`));
    if (config.databaseType) console.log(chalk.gray(`  Database: ${config.databaseType}`));
    const endpointsPath = getEndpointsPath();
    if (fs.existsSync(endpointsPath)) {
        try { const data = JSON.parse(fs.readFileSync(endpointsPath, 'utf-8')); console.log(chalk.gray(`  Endpoints: ${data.count}`)); } catch { }
    }
    try { const adapter = await getAdapter(); const logCount = await adapter.getLogCount(); console.log(chalk.gray(`  Logs: ${logCount}`)); } catch { }
    console.log('');
});

program.command('cleanup').description('Clean up old logs').option('--days <days>', 'Delete logs older than N days', String(SDK_DEFAULTS.LOG_TTL_DAYS)).action(async (options) => {
    console.log(chalk.cyan.bold('\n🧹 Cleanup\n'));
    const days = parseInt(options.days);
    const { confirm } = await inquirer.prompt([{ type: 'confirm', name: 'confirm', message: `Delete logs older than ${days} days?`, default: true }]);
    if (!confirm) { console.log(chalk.yellow('Cancelled.\n')); return; }
    try { const adapter = await getAdapter(); const deleted = await adapter.deleteLogs(days); console.log(chalk.green(`✓ Deleted ${deleted} logs\n`)); } catch (e) { console.log(chalk.red('Failed')); }
});

program.parse();
