/**
 * GateOps SDK Database Connection Resolver
 * 
 * Auto-detects the user's existing database configuration from
 * common environment variable patterns. No GateOps-specific vars required!
 */

import { DatabaseConfig, DatabaseType } from './types';
import { SDK_DEFAULTS } from '../config';
import * as path from 'path';

/**
 * Common environment variable patterns for database connections
 */
const DB_URL_PATTERNS = [
    // Most common
    'DATABASE_URL',
    'DB_URL',

    // PostgreSQL
    'POSTGRES_URL',
    'POSTGRESQL_URL',
    'PG_CONNECTION_STRING',
    'POSTGRES_URI',

    // MySQL
    'MYSQL_URL',
    'MYSQL_URI',
    'MYSQL_CONNECTION_STRING',

    // MongoDB
    'MONGODB_URI',
    'MONGODB_URL',
    'MONGO_URL',
    'MONGO_URI',
    'MONGO_CONNECTION_STRING',

    // Redis (skip for now, but could add later)
    // 'REDIS_URL',
];

/**
 * Common patterns for individual DB credentials
 */
const DB_CREDENTIAL_PATTERNS = {
    host: ['DB_HOST', 'DATABASE_HOST', 'POSTGRES_HOST', 'MYSQL_HOST', 'MONGODB_HOST'],
    port: ['DB_PORT', 'DATABASE_PORT', 'POSTGRES_PORT', 'MYSQL_PORT', 'MONGODB_PORT'],
    user: ['DB_USER', 'DB_USERNAME', 'DATABASE_USER', 'POSTGRES_USER', 'MYSQL_USER', 'MONGODB_USER'],
    password: ['DB_PASSWORD', 'DB_PASS', 'DATABASE_PASSWORD', 'POSTGRES_PASSWORD', 'MYSQL_PASSWORD', 'MONGODB_PASSWORD'],
    database: ['DB_NAME', 'DB_DATABASE', 'DATABASE_NAME', 'POSTGRES_DB', 'MYSQL_DATABASE', 'MONGODB_DATABASE'],
    type: ['DB_TYPE', 'DATABASE_TYPE', 'DB_DRIVER']
};

/**
 * Find the first matching env var from a list of patterns
 */
function findEnvVar(patterns: string[]): string | undefined {
    for (const pattern of patterns) {
        if (process.env[pattern]) {
            return process.env[pattern];
        }
    }
    return undefined;
}

/**
 * Parse a database URL and extract connection details
 */
export function parseDatabaseUrl(url: string): DatabaseConfig | null {
    try {
        // Handle SQLite file paths
        if (url.startsWith('sqlite://') || url.endsWith('.sqlite') || url.endsWith('.db')) {
            const filePath = url.replace('sqlite://', '');
            return {
                type: 'sqlite',
                path: filePath
            };
        }

        // Parse URL for other databases
        const parsed = new URL(url);
        const protocol = parsed.protocol.replace(':', '');

        let type: DatabaseType;
        let defaultPort: number;

        switch (protocol) {
            case 'postgres':
            case 'postgresql':
                type = 'postgres';
                defaultPort = 5432;
                break;
            case 'mysql':
            case 'mariadb':
                type = 'mysql';
                defaultPort = 3306;
                break;
            case 'mongodb':
            case 'mongodb+srv':
                type = 'mongodb';
                defaultPort = 27017;
                break;
            default:
                return null;
        }

        return {
            type,
            url,
            host: parsed.hostname,
            port: parsed.port ? parseInt(parsed.port) : defaultPort,
            user: parsed.username || undefined,
            password: parsed.password || undefined,
            database: parsed.pathname.replace('/', '') || undefined
        };
    } catch {
        return null;
    }
}

/**
 * Detect database type from individual credentials (if type not specified)
 */
function inferDatabaseType(host?: string, port?: number): DatabaseType {
    // If port is specified, try to infer from port
    if (port) {
        switch (port) {
            case 5432: return 'postgres';
            case 3306: return 'mysql';
            case 27017: return 'mongodb';
        }
    }

    // Check if host contains clues
    if (host) {
        const h = host.toLowerCase();
        if (h.includes('postgres') || h.includes('pg')) return 'postgres';
        if (h.includes('mysql') || h.includes('mariadb')) return 'mysql';
        if (h.includes('mongo')) return 'mongodb';
    }

    // Default to postgres as it's most common
    return 'postgres';
}

/**
 * Resolve database configuration from environment variables
 * 
 * Auto-detection priority:
 * 1. Scan for DATABASE_URL or similar URL patterns
 * 2. Scan for individual credentials (DB_HOST, DB_USER, etc.)
 * 3. Fallback to SQLite at .gateops/data.sqlite
 */
export function resolveDatabaseConfig(): DatabaseConfig {
    // 1. Check for URL-based connection strings
    for (const pattern of DB_URL_PATTERNS) {
        const url = process.env[pattern];
        if (url) {
            const parsed = parseDatabaseUrl(url);
            if (parsed) {
                console.log(`[GateOps] Auto-detected database from ${pattern}`);
                return parsed;
            }
        }
    }

    // 2. Check for individual credentials
    const host = findEnvVar(DB_CREDENTIAL_PATTERNS.host);
    const port = findEnvVar(DB_CREDENTIAL_PATTERNS.port);
    const user = findEnvVar(DB_CREDENTIAL_PATTERNS.user);
    const password = findEnvVar(DB_CREDENTIAL_PATTERNS.password);
    const database = findEnvVar(DB_CREDENTIAL_PATTERNS.database);
    const explicitType = findEnvVar(DB_CREDENTIAL_PATTERNS.type) as DatabaseType | undefined;

    // If we found a host, we have individual credentials
    if (host) {
        const portNum = port ? parseInt(port) : undefined;
        const type = explicitType || inferDatabaseType(host, portNum);

        // Build connection URL
        let url: string;
        const finalPort = portNum || getDefaultPort(type);

        if (type === 'mongodb') {
            url = `mongodb://${user ? `${user}:${password}@` : ''}${host}:${finalPort}/${database || 'gateops'}`;
        } else if (type === 'mysql') {
            url = `mysql://${user ? `${user}:${password}@` : ''}${host}:${finalPort}/${database || 'gateops'}`;
        } else {
            url = `postgres://${user ? `${user}:${password}@` : ''}${host}:${finalPort}/${database || 'gateops'}`;
        }

        console.log(`[GateOps] Auto-detected ${type} database from individual credentials`);
        return {
            type,
            url,
            host,
            port: finalPort,
            user,
            password,
            database
        };
    }

    // 3. Fallback to SQLite
    const sqlitePath = process.env.GATEOPS_DB_PATH || SDK_DEFAULTS.DEFAULT_DB_PATH;
    console.log('[GateOps] No database detected, using SQLite fallback');
    return {
        type: 'sqlite',
        path: path.isAbsolute(sqlitePath) ? sqlitePath : path.join(process.cwd(), sqlitePath)
    };
}

/**
 * Get default port for database type
 */
function getDefaultPort(type: DatabaseType): number {
    switch (type) {
        case 'postgres': return 5432;
        case 'mysql': return 3306;
        case 'mongodb': return 27017;
        default: return 0;
    }
}

/**
 * Get human-readable database type name
 */
export function getDatabaseTypeName(type: DatabaseType): string {
    switch (type) {
        case 'postgres': return 'PostgreSQL';
        case 'mysql': return 'MySQL';
        case 'mongodb': return 'MongoDB';
        case 'sqlite': return 'SQLite';
    }
}
