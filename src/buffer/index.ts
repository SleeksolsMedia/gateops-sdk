import { TrafficLog } from '../types';
import { SDK_DEFAULTS, getPanelUrl } from '../config';
import { getAdapter } from '../db';
import { saveToDisk, loadFromDisk, clearDiskBuffer, hasDiskBuffer } from './disk';
import axios from 'axios';

/**
 * Buffer Manager - handles in-memory buffering with disk overflow
 * 
 * Features:
 * - In-memory buffer with configurable size
 * - Auto-flush on size threshold or interval
 * - Dual write: local DB + Panel API
 * - Disk persistence for crash recovery
 */
class BufferManager {
    private buffer: TrafficLog[] = [];
    private flushInterval: NodeJS.Timeout | null = null;
    private isInitialized = false;
    private isFlushing = false;

    private maxSize: number;
    private intervalMs: number;
    private localOnly: boolean;
    private username: string;
    private apiKey: string;

    constructor() {
        this.maxSize = SDK_DEFAULTS.BUFFER_MAX_SIZE;
        this.intervalMs = SDK_DEFAULTS.BUFFER_FLUSH_INTERVAL;
        this.localOnly = false;
        this.username = '';
        this.apiKey = '';
    }

    /**
     * Initialize the buffer manager
     */
    initialize(options: {
        maxSize?: number;
        intervalMs?: number;
        localOnly?: boolean;
        username?: string;
        apiKey?: string;
    } = {}): void {
        if (this.isInitialized) {
            return;
        }

        this.maxSize = options.maxSize || SDK_DEFAULTS.BUFFER_MAX_SIZE;
        this.intervalMs = options.intervalMs || SDK_DEFAULTS.BUFFER_FLUSH_INTERVAL;
        this.localOnly = options.localOnly || false;
        this.username = options.username || process.env.GATEOPS_USERNAME || '';
        this.apiKey = options.apiKey || process.env.GATEOPS_API_KEY || '';

        // Recover from disk if needed
        this.recoverFromDisk();

        // Start flush interval
        this.startFlushInterval();

        // Register shutdown handlers
        this.registerShutdownHandlers();

        this.isInitialized = true;
    }

    /**
     * Push a log entry to the buffer
     */
    push(log: TrafficLog): void {
        this.buffer.push(log);

        // Check if we need to flush
        if (this.buffer.length >= this.maxSize) {
            this.flush();
        }
    }

    /**
     * Flush the buffer to database and Panel
     */
    async flush(): Promise<void> {
        if (this.isFlushing || this.buffer.length === 0) {
            return;
        }

        this.isFlushing = true;

        // Take current buffer and reset
        const logsToFlush = [...this.buffer];
        this.buffer = [];

        try {
            // Write to local database
            await this.writeToDatabase(logsToFlush);

            // Send to Panel (if not local-only mode)
            if (!this.localOnly && this.username && this.apiKey) {
                await this.sendToPanel(logsToFlush);
            }

            // Clear disk buffer on successful flush
            clearDiskBuffer();
        } catch (error) {
            console.error('[GateOps] Flush failed:', error);

            // Put logs back in buffer for retry
            this.buffer = [...logsToFlush, ...this.buffer];

            // Save to disk in case of crash
            saveToDisk(this.buffer);
        } finally {
            this.isFlushing = false;
        }
    }

    /**
     * Write logs to database using adapter
     */
    private async writeToDatabase(logs: TrafficLog[]): Promise<void> {
        try {
            const adapter = await getAdapter();

            const logsToInsert = logs.map(log => ({
                trace_id: log.trace_id,
                endpoint: log.endpoint,
                method: log.method,
                status: log.status,
                duration_ms: log.duration_ms,
                req_headers: log.req_headers,
                res_headers: log.res_headers,
                req_body: log.req_body,
                res_body: log.res_body,
                query_params: log.query_params,
                ip_address: log.ip_address,
                user_agent: log.user_agent,
                created_at: log.created_at
            }));

            await adapter.insertLogs(logsToInsert);
        } catch (error) {
            console.error('[GateOps] Failed to write to database:', error);
            throw error;
        }
    }

    /**
     * Send logs to Panel API
     */
    private async sendToPanel(logs: TrafficLog[]): Promise<void> {
        const url = getPanelUrl('LOGS');

        try {
            await axios.post(url, {
                logs: logs.map(log => ({
                    ...log,
                    created_at: log.created_at.toISOString()
                }))
            }, {
                headers: {
                    'Content-Type': 'application/json',
                    'x-gateops-username': this.username,
                    'x-gateops-api-key': this.apiKey
                },
                timeout: 10000 // 10 second timeout
            });
        } catch (error) {
            // Log but don't throw - local DB write is the priority
            console.warn('[GateOps] Failed to send logs to Panel:',
                axios.isAxiosError(error) ? error.message : error
            );
        }
    }

    /**
     * Recover logs from disk buffer
     */
    private recoverFromDisk(): void {
        if (hasDiskBuffer()) {
            const recoveredLogs = loadFromDisk();
            if (recoveredLogs.length > 0) {
                this.buffer = [...recoveredLogs, ...this.buffer];
                clearDiskBuffer();

                // Trigger flush of recovered logs
                setTimeout(() => this.flush(), 1000);
            }
        }
    }

    /**
     * Start the periodic flush interval
     */
    private startFlushInterval(): void {
        if (this.flushInterval) {
            clearInterval(this.flushInterval);
        }

        this.flushInterval = setInterval(() => {
            this.flush();
        }, this.intervalMs);

        // Don't keep Node.js alive just for this
        this.flushInterval.unref();
    }

    /**
     * Register handlers for graceful shutdown
     */
    private registerShutdownHandlers(): void {
        const gracefulShutdown = () => {
            // Save buffer to disk before exit
            if (this.buffer.length > 0) {
                saveToDisk(this.buffer);
            }

            // Try to flush synchronously (best effort)
            this.flush();

            // Clear interval
            if (this.flushInterval) {
                clearInterval(this.flushInterval);
            }
        };

        process.on('SIGINT', gracefulShutdown);
        process.on('SIGTERM', gracefulShutdown);
        process.on('beforeExit', gracefulShutdown);

        // Handle uncaught exceptions - save to disk
        process.on('uncaughtException', (error) => {
            console.error('[GateOps] Uncaught exception, saving buffer to disk:', error);
            saveToDisk(this.buffer);
        });
    }

    /**
     * Get current buffer size
     */
    getSize(): number {
        return this.buffer.length;
    }

    /**
     * Shutdown the buffer manager
     */
    shutdown(): void {
        if (this.flushInterval) {
            clearInterval(this.flushInterval);
            this.flushInterval = null;
        }

        // Final flush
        if (this.buffer.length > 0) {
            saveToDisk(this.buffer);
        }

        this.isInitialized = false;
    }
}

// Export singleton instance
export const buffer = new BufferManager();

// Re-export disk utilities
export { saveToDisk, loadFromDisk, clearDiskBuffer, hasDiskBuffer } from './disk';
