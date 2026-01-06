/**
 * PostgreSQL Database Adapter
 * 
 * Uses pg + Drizzle ORM
 */

import { Pool, PoolClient } from 'pg';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import {
    DatabaseAdapter,
    DatabaseConfig,
    TrafficLogInsert,
    TrafficLog,
    LogQueryOptions,
    EndpointInsert,
    Endpoint
} from '../types';

export class PostgresAdapter implements DatabaseAdapter {
    readonly type = 'postgres' as const;
    private pool: Pool | null = null;
    private db: NodePgDatabase | null = null;
    private config: DatabaseConfig;

    constructor(config: DatabaseConfig) {
        this.config = config;
    }

    get isConnected(): boolean {
        return this.pool !== null;
    }

    async connect(): Promise<void> {
        if (this.pool) return;

        this.pool = new Pool({
            connectionString: this.config.url,
            host: this.config.host,
            port: this.config.port,
            user: this.config.user,
            password: this.config.password,
            database: this.config.database,
            max: 10,
            idleTimeoutMillis: 30000
        });

        this.db = drizzle(this.pool);
    }

    async disconnect(): Promise<void> {
        if (this.pool) {
            await this.pool.end();
            this.pool = null;
            this.db = null;
        }
    }

    async runMigrations(): Promise<void> {
        if (!this.db) throw new Error('Database not connected');

        // Create traffic_logs table
        await this.db.execute(sql`
            CREATE TABLE IF NOT EXISTS gateops_traffic_logs (
                id SERIAL PRIMARY KEY,
                trace_id VARCHAR(255) NOT NULL,
                endpoint VARCHAR(500) NOT NULL,
                method VARCHAR(10) NOT NULL,
                status INTEGER NOT NULL,
                duration_ms INTEGER NOT NULL,
                req_headers TEXT,
                res_headers TEXT,
                req_body TEXT,
                res_body TEXT,
                query_params TEXT,
                ip_address VARCHAR(45),
                user_agent TEXT,
                created_at TIMESTAMP NOT NULL DEFAULT NOW()
            )
        `);

        // Create indexes
        await this.db.execute(sql`CREATE INDEX IF NOT EXISTS idx_pg_logs_created_at ON gateops_traffic_logs(created_at)`);
        await this.db.execute(sql`CREATE INDEX IF NOT EXISTS idx_pg_logs_endpoint ON gateops_traffic_logs(endpoint, method)`);
        await this.db.execute(sql`CREATE INDEX IF NOT EXISTS idx_pg_logs_status ON gateops_traffic_logs(status)`);

        // Create endpoints table
        await this.db.execute(sql`
            CREATE TABLE IF NOT EXISTS gateops_endpoints (
                id SERIAL PRIMARY KEY,
                path VARCHAR(500) NOT NULL,
                method VARCHAR(10) NOT NULL,
                detected_schema TEXT,
                middleware_names TEXT,
                last_seen TIMESTAMP NOT NULL DEFAULT NOW(),
                UNIQUE(path, method)
            )
        `);

        // Create config table
        await this.db.execute(sql`
            CREATE TABLE IF NOT EXISTS gateops_config (
                key VARCHAR(255) PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT NOW()
            )
        `);
    }

    async insertLog(log: TrafficLogInsert): Promise<void> {
        if (!this.db) throw new Error('Database not connected');

        await this.db.execute(sql`
            INSERT INTO gateops_traffic_logs 
            (trace_id, endpoint, method, status, duration_ms, req_headers, res_headers, req_body, res_body, query_params, ip_address, user_agent, created_at)
            VALUES (${log.trace_id}, ${log.endpoint}, ${log.method}, ${log.status}, ${log.duration_ms}, ${log.req_headers || null}, ${log.res_headers || null}, ${log.req_body || null}, ${log.res_body || null}, ${log.query_params || null}, ${log.ip_address || null}, ${log.user_agent || null}, ${log.created_at})
        `);
    }

    async insertLogs(logs: TrafficLogInsert[]): Promise<void> {
        if (!this.pool) throw new Error('Database not connected');

        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
            for (const log of logs) {
                await client.query(
                    `INSERT INTO gateops_traffic_logs 
                    (trace_id, endpoint, method, status, duration_ms, req_headers, res_headers, req_body, res_body, query_params, ip_address, user_agent, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
                    [log.trace_id, log.endpoint, log.method, log.status, log.duration_ms, log.req_headers, log.res_headers, log.req_body, log.res_body, log.query_params, log.ip_address, log.user_agent, log.created_at]
                );
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async getLogs(options: LogQueryOptions = {}): Promise<TrafficLog[]> {
        if (!this.pool) throw new Error('Database not connected');

        let query = 'SELECT * FROM gateops_traffic_logs WHERE 1=1';
        const params: any[] = [];
        let paramIndex = 1;

        if (options.endpoint) {
            query += ` AND endpoint = $${paramIndex++}`;
            params.push(options.endpoint);
        }
        if (options.method) {
            query += ` AND method = $${paramIndex++}`;
            params.push(options.method);
        }
        if (options.status) {
            query += ` AND status = $${paramIndex++}`;
            params.push(options.status);
        }
        if (options.startDate) {
            query += ` AND created_at >= $${paramIndex++}`;
            params.push(options.startDate);
        }
        if (options.endDate) {
            query += ` AND created_at <= $${paramIndex++}`;
            params.push(options.endDate);
        }

        query += ' ORDER BY created_at DESC';

        if (options.limit) {
            query += ` LIMIT $${paramIndex++}`;
            params.push(options.limit);
        }
        if (options.offset) {
            query += ` OFFSET $${paramIndex++}`;
            params.push(options.offset);
        }

        const result = await this.pool.query(query, params);
        return result.rows;
    }

    async getLogCount(): Promise<number> {
        if (!this.pool) throw new Error('Database not connected');
        const result = await this.pool.query('SELECT COUNT(*) as count FROM gateops_traffic_logs');
        return parseInt(result.rows[0].count);
    }

    async deleteLogs(olderThanDays: number): Promise<number> {
        if (!this.pool) throw new Error('Database not connected');

        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - olderThanDays);

        const result = await this.pool.query(
            'DELETE FROM gateops_traffic_logs WHERE created_at < $1',
            [cutoffDate]
        );

        return result.rowCount || 0;
    }

    async upsertEndpoint(endpoint: EndpointInsert): Promise<void> {
        if (!this.pool) throw new Error('Database not connected');

        await this.pool.query(
            `INSERT INTO gateops_endpoints (path, method, detected_schema, middleware_names, last_seen)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT(path, method) DO UPDATE SET
                detected_schema = $3,
                middleware_names = $4,
                last_seen = $5`,
            [endpoint.path, endpoint.method, endpoint.detected_schema, endpoint.middleware_names, endpoint.last_seen]
        );
    }

    async getEndpoints(): Promise<Endpoint[]> {
        if (!this.pool) throw new Error('Database not connected');
        const result = await this.pool.query('SELECT * FROM gateops_endpoints ORDER BY last_seen DESC');
        return result.rows;
    }

    async getConfig(key: string): Promise<string | null> {
        if (!this.pool) throw new Error('Database not connected');
        const result = await this.pool.query('SELECT value FROM gateops_config WHERE key = $1', [key]);
        return result.rows[0]?.value || null;
    }

    async setConfig(key: string, value: string): Promise<void> {
        if (!this.pool) throw new Error('Database not connected');

        await this.pool.query(
            `INSERT INTO gateops_config (key, value, updated_at)
            VALUES ($1, $2, NOW())
            ON CONFLICT(key) DO UPDATE SET value = $2, updated_at = NOW()`,
            [key, value]
        );
    }
}
