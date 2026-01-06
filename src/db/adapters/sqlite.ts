/**
 * SQLite Database Adapter
 * 
 * Uses better-sqlite3 + Drizzle ORM
 * This is the FALLBACK adapter when no other database is configured
 */

import Database from 'better-sqlite3';
import { drizzle, BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { sql } from 'drizzle-orm';
import * as fs from 'fs';
import * as path from 'path';
import {
    DatabaseAdapter,
    DatabaseConfig,
    TrafficLogInsert,
    TrafficLog,
    LogQueryOptions,
    EndpointInsert,
    Endpoint
} from '../types';

export class SQLiteAdapter implements DatabaseAdapter {
    readonly type = 'sqlite' as const;
    private db: BetterSQLite3Database | null = null;
    private sqliteDb: Database.Database | null = null;
    private dbPath: string;

    constructor(config: DatabaseConfig) {
        this.dbPath = config.path || '.gateops/data.sqlite';
    }

    get isConnected(): boolean {
        return this.db !== null;
    }

    async connect(): Promise<void> {
        if (this.db) return;

        // Ensure directory exists
        const dir = path.dirname(this.dbPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        // Create SQLite connection
        this.sqliteDb = new Database(this.dbPath);
        this.sqliteDb.pragma('journal_mode = WAL');

        // Create Drizzle instance
        this.db = drizzle(this.sqliteDb);
    }

    async disconnect(): Promise<void> {
        if (this.sqliteDb) {
            this.sqliteDb.close();
            this.sqliteDb = null;
            this.db = null;
        }
    }

    async runMigrations(): Promise<void> {
        if (!this.db) throw new Error('Database not connected');

        // Create traffic_logs table
        this.db.run(sql`
            CREATE TABLE IF NOT EXISTS gateops_traffic_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                trace_id TEXT NOT NULL,
                endpoint TEXT NOT NULL,
                method TEXT NOT NULL,
                status INTEGER NOT NULL,
                duration_ms INTEGER NOT NULL,
                req_headers TEXT,
                res_headers TEXT,
                req_body TEXT,
                res_body TEXT,
                query_params TEXT,
                ip_address TEXT,
                user_agent TEXT,
                created_at INTEGER NOT NULL
            )
        `);

        // Create indexes
        this.db.run(sql`CREATE INDEX IF NOT EXISTS idx_logs_created_at ON gateops_traffic_logs(created_at)`);
        this.db.run(sql`CREATE INDEX IF NOT EXISTS idx_logs_endpoint ON gateops_traffic_logs(endpoint, method)`);
        this.db.run(sql`CREATE INDEX IF NOT EXISTS idx_logs_status ON gateops_traffic_logs(status)`);

        // Create endpoints table
        this.db.run(sql`
            CREATE TABLE IF NOT EXISTS gateops_endpoints (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT NOT NULL,
                method TEXT NOT NULL,
                detected_schema TEXT,
                middleware_names TEXT,
                last_seen INTEGER NOT NULL,
                UNIQUE(path, method)
            )
        `);

        // Create config table
        this.db.run(sql`
            CREATE TABLE IF NOT EXISTS gateops_config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER
            )
        `);
    }

    async insertLog(log: TrafficLogInsert): Promise<void> {
        if (!this.db) throw new Error('Database not connected');

        this.db.run(sql`
            INSERT INTO gateops_traffic_logs 
            (trace_id, endpoint, method, status, duration_ms, req_headers, res_headers, req_body, res_body, query_params, ip_address, user_agent, created_at)
            VALUES (${log.trace_id}, ${log.endpoint}, ${log.method}, ${log.status}, ${log.duration_ms}, ${log.req_headers || null}, ${log.res_headers || null}, ${log.req_body || null}, ${log.res_body || null}, ${log.query_params || null}, ${log.ip_address || null}, ${log.user_agent || null}, ${Math.floor(log.created_at.getTime() / 1000)})
        `);
    }

    async insertLogs(logs: TrafficLogInsert[]): Promise<void> {
        for (const log of logs) {
            await this.insertLog(log);
        }
    }

    async getLogs(options: LogQueryOptions = {}): Promise<TrafficLog[]> {
        if (!this.sqliteDb) throw new Error('Database not connected');

        let query = 'SELECT * FROM gateops_traffic_logs WHERE 1=1';
        const params: any[] = [];

        if (options.endpoint) {
            query += ' AND endpoint = ?';
            params.push(options.endpoint);
        }
        if (options.method) {
            query += ' AND method = ?';
            params.push(options.method);
        }
        if (options.status) {
            query += ' AND status = ?';
            params.push(options.status);
        }
        if (options.startDate) {
            query += ' AND created_at >= ?';
            params.push(Math.floor(options.startDate.getTime() / 1000));
        }
        if (options.endDate) {
            query += ' AND created_at <= ?';
            params.push(Math.floor(options.endDate.getTime() / 1000));
        }

        query += ' ORDER BY created_at DESC';

        if (options.limit) {
            query += ' LIMIT ?';
            params.push(options.limit);
        }
        if (options.offset) {
            query += ' OFFSET ?';
            params.push(options.offset);
        }

        const stmt = this.sqliteDb.prepare(query);
        const rows = stmt.all(...params) as any[];

        return rows.map(row => ({
            ...row,
            created_at: new Date(row.created_at * 1000)
        }));
    }

    async getLogCount(): Promise<number> {
        if (!this.sqliteDb) throw new Error('Database not connected');
        const result = this.sqliteDb.prepare('SELECT COUNT(*) as count FROM gateops_traffic_logs').get() as any;
        return result.count;
    }

    async deleteLogs(olderThanDays: number): Promise<number> {
        if (!this.db) throw new Error('Database not connected');

        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - olderThanDays);
        const cutoffTimestamp = Math.floor(cutoffDate.getTime() / 1000);

        const result = this.db.run(sql`
            DELETE FROM gateops_traffic_logs WHERE created_at < ${cutoffTimestamp}
        `);

        return result.changes;
    }

    async upsertEndpoint(endpoint: EndpointInsert): Promise<void> {
        if (!this.db) throw new Error('Database not connected');

        this.db.run(sql`
            INSERT INTO gateops_endpoints (path, method, detected_schema, middleware_names, last_seen)
            VALUES (${endpoint.path}, ${endpoint.method}, ${endpoint.detected_schema || null}, ${endpoint.middleware_names || null}, ${Math.floor(endpoint.last_seen.getTime() / 1000)})
            ON CONFLICT(path, method) DO UPDATE SET
                detected_schema = ${endpoint.detected_schema || null},
                middleware_names = ${endpoint.middleware_names || null},
                last_seen = ${Math.floor(endpoint.last_seen.getTime() / 1000)}
        `);
    }

    async getEndpoints(): Promise<Endpoint[]> {
        if (!this.sqliteDb) throw new Error('Database not connected');

        const rows = this.sqliteDb.prepare('SELECT * FROM gateops_endpoints ORDER BY last_seen DESC').all() as any[];

        return rows.map(row => ({
            ...row,
            last_seen: new Date(row.last_seen * 1000)
        }));
    }

    async getConfig(key: string): Promise<string | null> {
        if (!this.sqliteDb) throw new Error('Database not connected');

        const row = this.sqliteDb.prepare('SELECT value FROM gateops_config WHERE key = ?').get(key) as any;
        return row?.value || null;
    }

    async setConfig(key: string, value: string): Promise<void> {
        if (!this.db) throw new Error('Database not connected');

        this.db.run(sql`
            INSERT INTO gateops_config (key, value, updated_at)
            VALUES (${key}, ${value}, ${Math.floor(Date.now() / 1000)})
            ON CONFLICT(key) DO UPDATE SET value = ${value}, updated_at = ${Math.floor(Date.now() / 1000)}
        `);
    }
}
