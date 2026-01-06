/**
 * MySQL Database Adapter
 * 
 * Uses mysql2 + Drizzle ORM
 */

import mysql from 'mysql2/promise';
import { drizzle, MySql2Database } from 'drizzle-orm/mysql2';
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

export class MySQLAdapter implements DatabaseAdapter {
    readonly type = 'mysql' as const;
    private pool: mysql.Pool | null = null;
    private db: MySql2Database | null = null;
    private config: DatabaseConfig;

    constructor(config: DatabaseConfig) {
        this.config = config;
    }

    get isConnected(): boolean {
        return this.pool !== null;
    }

    async connect(): Promise<void> {
        if (this.pool) return;

        this.pool = mysql.createPool({
            uri: this.config.url,
            host: this.config.host,
            port: this.config.port,
            user: this.config.user,
            password: this.config.password,
            database: this.config.database,
            waitForConnections: true,
            connectionLimit: 10,
            queueLimit: 0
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
        if (!this.pool) throw new Error('Database not connected');

        // Create traffic_logs table
        await this.pool.execute(`
            CREATE TABLE IF NOT EXISTS gateops_traffic_logs (
                id INT AUTO_INCREMENT PRIMARY KEY,
                trace_id VARCHAR(255) NOT NULL,
                endpoint VARCHAR(500) NOT NULL,
                method VARCHAR(10) NOT NULL,
                status INT NOT NULL,
                duration_ms INT NOT NULL,
                req_headers TEXT,
                res_headers TEXT,
                req_body TEXT,
                res_body TEXT,
                query_params TEXT,
                ip_address VARCHAR(45),
                user_agent TEXT,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_mysql_logs_created_at (created_at),
                INDEX idx_mysql_logs_endpoint (endpoint, method),
                INDEX idx_mysql_logs_status (status)
            )
        `);

        // Create endpoints table
        await this.pool.execute(`
            CREATE TABLE IF NOT EXISTS gateops_endpoints (
                id INT AUTO_INCREMENT PRIMARY KEY,
                path VARCHAR(500) NOT NULL,
                method VARCHAR(10) NOT NULL,
                detected_schema TEXT,
                middleware_names TEXT,
                last_seen DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY unique_path_method (path, method)
            )
        `);

        // Create config table
        await this.pool.execute(`
            CREATE TABLE IF NOT EXISTS gateops_config (
                \`key\` VARCHAR(255) PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            )
        `);
    }

    async insertLog(log: TrafficLogInsert): Promise<void> {
        if (!this.pool) throw new Error('Database not connected');

        await this.pool.execute(
            `INSERT INTO gateops_traffic_logs 
            (trace_id, endpoint, method, status, duration_ms, req_headers, res_headers, req_body, res_body, query_params, ip_address, user_agent, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [log.trace_id, log.endpoint, log.method, log.status, log.duration_ms, log.req_headers, log.res_headers, log.req_body, log.res_body, log.query_params, log.ip_address, log.user_agent, log.created_at]
        );
    }

    async insertLogs(logs: TrafficLogInsert[]): Promise<void> {
        if (!this.pool) throw new Error('Database not connected');

        const connection = await this.pool.getConnection();
        try {
            await connection.beginTransaction();
            for (const log of logs) {
                await connection.execute(
                    `INSERT INTO gateops_traffic_logs 
                    (trace_id, endpoint, method, status, duration_ms, req_headers, res_headers, req_body, res_body, query_params, ip_address, user_agent, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [log.trace_id, log.endpoint, log.method, log.status, log.duration_ms, log.req_headers, log.res_headers, log.req_body, log.res_body, log.query_params, log.ip_address, log.user_agent, log.created_at]
                );
            }
            await connection.commit();
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    async getLogs(options: LogQueryOptions = {}): Promise<TrafficLog[]> {
        if (!this.pool) throw new Error('Database not connected');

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
            params.push(options.startDate);
        }
        if (options.endDate) {
            query += ' AND created_at <= ?';
            params.push(options.endDate);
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

        const [rows] = await this.pool.execute(query, params);
        return rows as TrafficLog[];
    }

    async getLogCount(): Promise<number> {
        if (!this.pool) throw new Error('Database not connected');
        const [rows] = await this.pool.execute('SELECT COUNT(*) as count FROM gateops_traffic_logs');
        return (rows as any)[0].count;
    }

    async deleteLogs(olderThanDays: number): Promise<number> {
        if (!this.pool) throw new Error('Database not connected');

        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - olderThanDays);

        const [result] = await this.pool.execute(
            'DELETE FROM gateops_traffic_logs WHERE created_at < ?',
            [cutoffDate]
        );

        return (result as any).affectedRows || 0;
    }

    async upsertEndpoint(endpoint: EndpointInsert): Promise<void> {
        if (!this.pool) throw new Error('Database not connected');

        await this.pool.execute(
            `INSERT INTO gateops_endpoints (path, method, detected_schema, middleware_names, last_seen)
            VALUES (?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                detected_schema = VALUES(detected_schema),
                middleware_names = VALUES(middleware_names),
                last_seen = VALUES(last_seen)`,
            [endpoint.path, endpoint.method, endpoint.detected_schema, endpoint.middleware_names, endpoint.last_seen]
        );
    }

    async getEndpoints(): Promise<Endpoint[]> {
        if (!this.pool) throw new Error('Database not connected');
        const [rows] = await this.pool.execute('SELECT * FROM gateops_endpoints ORDER BY last_seen DESC');
        return rows as Endpoint[];
    }

    async getConfig(key: string): Promise<string | null> {
        if (!this.pool) throw new Error('Database not connected');
        const [rows] = await this.pool.execute('SELECT value FROM gateops_config WHERE `key` = ?', [key]);
        return (rows as any)[0]?.value || null;
    }

    async setConfig(key: string, value: string): Promise<void> {
        if (!this.pool) throw new Error('Database not connected');

        await this.pool.execute(
            `INSERT INTO gateops_config (\`key\`, value)
            VALUES (?, ?)
            ON DUPLICATE KEY UPDATE value = VALUES(value)`,
            [key, value]
        );
    }
}
