/**
 * MongoDB Database Adapter
 * 
 * Uses Mongoose ODM
 */

import mongoose, { Schema, Model, Connection } from 'mongoose';
import {
    DatabaseAdapter,
    DatabaseConfig,
    TrafficLogInsert,
    TrafficLog,
    LogQueryOptions,
    EndpointInsert,
    Endpoint
} from '../types';

// Traffic Log Schema
const trafficLogSchema = new Schema({
    trace_id: { type: String, required: true, index: true },
    endpoint: { type: String, required: true, index: true },
    method: { type: String, required: true },
    status: { type: Number, required: true, index: true },
    duration_ms: { type: Number, required: true },
    req_headers: { type: String },
    res_headers: { type: String },
    req_body: { type: String },
    res_body: { type: String },
    query_params: { type: String },
    ip_address: { type: String },
    user_agent: { type: String },
    created_at: { type: Date, required: true, default: Date.now, index: true }
});

// Endpoint Schema
const endpointSchema = new Schema({
    path: { type: String, required: true },
    method: { type: String, required: true },
    detected_schema: { type: String },
    middleware_names: { type: String },
    last_seen: { type: Date, required: true, default: Date.now }
});
endpointSchema.index({ path: 1, method: 1 }, { unique: true });

// Config Schema
const configSchema = new Schema({
    key: { type: String, required: true, unique: true },
    value: { type: String, required: true },
    updated_at: { type: Date, default: Date.now }
});

export class MongoDBAdapter implements DatabaseAdapter {
    readonly type = 'mongodb' as const;
    private connection: Connection | null = null;
    private TrafficLogModel: Model<any> | null = null;
    private EndpointModel: Model<any> | null = null;
    private ConfigModel: Model<any> | null = null;
    private config: DatabaseConfig;

    constructor(config: DatabaseConfig) {
        this.config = config;
    }

    get isConnected(): boolean {
        return this.connection?.readyState === 1;
    }

    async connect(): Promise<void> {
        if (this.connection) return;

        const url = this.config.url || `mongodb://${this.config.host}:${this.config.port}/${this.config.database}`;

        this.connection = mongoose.createConnection(url, {
            maxPoolSize: 10,
            serverSelectionTimeoutMS: 5000
        });

        // Wait for connection
        await new Promise<void>((resolve, reject) => {
            this.connection!.on('connected', () => resolve());
            this.connection!.on('error', (err: Error) => reject(err));
        });

        // Create models
        this.TrafficLogModel = this.connection.model('GateOpsTrafficLog', trafficLogSchema, 'gateops_traffic_logs');
        this.EndpointModel = this.connection.model('GateOpsEndpoint', endpointSchema, 'gateops_endpoints');
        this.ConfigModel = this.connection.model('GateOpsConfig', configSchema, 'gateops_config');
    }

    async disconnect(): Promise<void> {
        if (this.connection) {
            await this.connection.close();
            this.connection = null;
            this.TrafficLogModel = null;
            this.EndpointModel = null;
            this.ConfigModel = null;
        }
    }

    async runMigrations(): Promise<void> {
        // MongoDB doesn't need explicit migrations - schemas are applied automatically
        // Just ensure indexes are created
        if (this.TrafficLogModel) {
            await this.TrafficLogModel.ensureIndexes();
        }
        if (this.EndpointModel) {
            await this.EndpointModel.ensureIndexes();
        }
        if (this.ConfigModel) {
            await this.ConfigModel.ensureIndexes();
        }
    }

    async insertLog(log: TrafficLogInsert): Promise<void> {
        if (!this.TrafficLogModel) throw new Error('Database not connected');
        await this.TrafficLogModel.create(log);
    }

    async insertLogs(logs: TrafficLogInsert[]): Promise<void> {
        if (!this.TrafficLogModel) throw new Error('Database not connected');
        await this.TrafficLogModel.insertMany(logs);
    }

    async getLogs(options: LogQueryOptions = {}): Promise<TrafficLog[]> {
        if (!this.TrafficLogModel) throw new Error('Database not connected');

        const query: any = {};

        if (options.endpoint) query.endpoint = options.endpoint;
        if (options.method) query.method = options.method;
        if (options.status) query.status = options.status;
        if (options.startDate || options.endDate) {
            query.created_at = {};
            if (options.startDate) query.created_at.$gte = options.startDate;
            if (options.endDate) query.created_at.$lte = options.endDate;
        }

        let cursor = this.TrafficLogModel.find(query).sort({ created_at: -1 });

        if (options.limit) cursor = cursor.limit(options.limit);
        if (options.offset) cursor = cursor.skip(options.offset);

        const docs = await cursor.lean().exec();
        return docs.map((doc: any) => ({
            id: doc._id.toString(),
            trace_id: doc.trace_id,
            endpoint: doc.endpoint,
            method: doc.method,
            status: doc.status,
            duration_ms: doc.duration_ms,
            req_headers: doc.req_headers,
            res_headers: doc.res_headers,
            req_body: doc.req_body,
            res_body: doc.res_body,
            query_params: doc.query_params,
            ip_address: doc.ip_address,
            user_agent: doc.user_agent,
            created_at: doc.created_at
        }));
    }

    async getLogCount(): Promise<number> {
        if (!this.TrafficLogModel) throw new Error('Database not connected');
        return await this.TrafficLogModel.countDocuments();
    }

    async deleteLogs(olderThanDays: number): Promise<number> {
        if (!this.TrafficLogModel) throw new Error('Database not connected');

        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - olderThanDays);

        const result = await this.TrafficLogModel.deleteMany({
            created_at: { $lt: cutoffDate }
        });

        return result.deletedCount || 0;
    }

    async upsertEndpoint(endpoint: EndpointInsert): Promise<void> {
        if (!this.EndpointModel) throw new Error('Database not connected');

        await this.EndpointModel.findOneAndUpdate(
            { path: endpoint.path, method: endpoint.method },
            endpoint,
            { upsert: true, new: true }
        );
    }

    async getEndpoints(): Promise<Endpoint[]> {
        if (!this.EndpointModel) throw new Error('Database not connected');

        const docs = await this.EndpointModel.find().sort({ last_seen: -1 }).lean().exec();
        return docs.map((doc: any) => ({
            id: doc._id.toString(),
            path: doc.path,
            method: doc.method,
            detected_schema: doc.detected_schema,
            middleware_names: doc.middleware_names,
            last_seen: doc.last_seen
        }));
    }

    async getConfig(key: string): Promise<string | null> {
        if (!this.ConfigModel) throw new Error('Database not connected');

        const doc = await this.ConfigModel.findOne({ key }).lean().exec();
        return doc?.value || null;
    }

    async setConfig(key: string, value: string): Promise<void> {
        if (!this.ConfigModel) throw new Error('Database not connected');

        await this.ConfigModel.findOneAndUpdate(
            { key },
            { key, value, updated_at: new Date() },
            { upsert: true }
        );
    }
}
