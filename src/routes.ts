import { Router, Request, Response } from 'express';
import { SDK_DEFAULTS } from './config';
import { getAdapter, isConnected as isDbConnected } from './db';

/**
 * GateOps Exposed Routes
 * 
 * Routes exposed on the user's Express app for Panel to query.
 * All routes are prefixed with /.well-known/gateops/
 * 
 * Authentication: x-gateops-username + x-gateops-api-key headers
 */

const router = Router();

/**
 * Authentication middleware for exposed routes
 */
function authenticate(req: Request, res: Response, next: Function): void {
    const username = req.headers['x-gateops-username'] as string;
    const apiKey = req.headers['x-gateops-api-key'] as string;

    const expectedUsername = process.env.GATEOPS_USERNAME;
    const expectedApiKey = process.env.GATEOPS_API_KEY;

    if (!expectedUsername || !expectedApiKey) {
        res.status(503).json({
            error: 'GateOps not configured',
            message: 'GATEOPS_USERNAME and GATEOPS_API_KEY must be set'
        });
        return;
    }

    if (username !== expectedUsername || apiKey !== expectedApiKey) {
        res.status(401).json({
            error: 'Unauthorized',
            message: 'Invalid credentials'
        });
        return;
    }

    next();
}

// Apply auth to all routes
router.use(authenticate);

/**
 * GET /.well-known/gateops/health
 * 
 * Health check endpoint, returns SDK version and status
 */
router.get('/health', (_req: Request, res: Response) => {
    res.json({
        status: 'ok',
        version: require('../package.json').version,
        dbConnected: isDbConnected(),
        timestamp: new Date().toISOString()
    });
});

/**
 * GET /.well-known/gateops/logs
 * 
 * Fetch traffic logs with pagination and filters
 */
router.get('/logs', async (req: Request, res: Response) => {
    try {
        const adapter = await getAdapter();

        // Pagination
        const page = Math.max(1, parseInt(req.query.page as string) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
        const offset = (page - 1) * limit;

        // Build query options
        const options: any = { limit, offset };

        if (req.query.endpoint) options.endpoint = req.query.endpoint;
        if (req.query.method) options.method = (req.query.method as string).toUpperCase();
        if (req.query.status) options.status = parseInt(req.query.status as string);
        if (req.query.from) options.startDate = new Date(req.query.from as string);
        if (req.query.to) options.endDate = new Date(req.query.to as string);

        const logs = await adapter.getLogs(options);
        const total = await adapter.getLogCount();

        res.json({
            logs,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit)
            }
        });
    } catch (error) {
        console.error('[GateOps] Error fetching logs:', error);
        res.status(500).json({ error: 'Failed to fetch logs' });
    }
});

/**
 * GET /.well-known/gateops/logs/:traceId
 * 
 * Get a single log entry by trace ID
 */
router.get('/logs/:traceId', async (req: Request, res: Response) => {
    try {
        const adapter = await getAdapter();

        const logs = await adapter.getLogs({ limit: 1 });
        // For now, we don't have a direct trace_id query - filter manually
        const log = logs.find(l => l.trace_id === req.params.traceId);

        if (!log) {
            res.status(404).json({ error: 'Log not found' });
            return;
        }

        res.json(log);
    } catch (error) {
        console.error('[GateOps] Error fetching log:', error);
        res.status(500).json({ error: 'Failed to fetch log' });
    }
});

/**
 * GET /.well-known/gateops/endpoints
 * 
 * Get all discovered endpoints
 */
router.get('/endpoints', async (_req: Request, res: Response) => {
    try {
        const adapter = await getAdapter();
        const endpoints = await adapter.getEndpoints();

        res.json({
            endpoints,
            total: endpoints.length
        });
    } catch (error) {
        console.error('[GateOps] Error fetching endpoints:', error);
        res.status(500).json({ error: 'Failed to fetch endpoints' });
    }
});

/**
 * GET /.well-known/gateops/config
 * 
 * Get SDK configuration
 */
router.get('/config', async (_req: Request, res: Response) => {
    try {
        const adapter = await getAdapter();

        // Get custom config values
        const configKeys = ['latency_rules', 'ignore_paths', 'custom_headers'];
        const configObj: Record<string, unknown> = {};

        for (const key of configKeys) {
            const value = await adapter.getConfig(key);
            if (value) {
                try {
                    configObj[key] = JSON.parse(value);
                } catch {
                    configObj[key] = value;
                }
            }
        }

        res.json({
            config: configObj,
            defaults: {
                bufferSize: SDK_DEFAULTS.BUFFER_MAX_SIZE,
                flushInterval: SDK_DEFAULTS.BUFFER_FLUSH_INTERVAL,
                maxBodySize: SDK_DEFAULTS.MAX_BODY_SIZE,
                logTtlDays: SDK_DEFAULTS.LOG_TTL_DAYS
            }
        });
    } catch (error) {
        console.error('[GateOps] Error fetching config:', error);
        res.status(500).json({ error: 'Failed to fetch config' });
    }
});

/**
 * GET /.well-known/gateops/stats
 * 
 * Get basic statistics
 */
router.get('/stats', async (_req: Request, res: Response) => {
    try {
        const adapter = await getAdapter();

        const logs = await adapter.getLogs({ limit: 1000 });
        const endpoints = await adapter.getEndpoints();

        // Calculate stats
        const errors = logs.filter(l => l.status >= 500);
        const avgDuration = logs.length > 0
            ? logs.reduce((sum, l) => sum + l.duration_ms, 0) / logs.length
            : 0;

        res.json({
            totalLogs: await adapter.getLogCount(),
            totalEndpoints: endpoints.length,
            errorCount: errors.length,
            errorRate: logs.length > 0
                ? ((errors.length / logs.length) * 100).toFixed(2) + '%'
                : '0%',
            avgDurationMs: Math.round(avgDuration)
        });
    } catch (error) {
        console.error('[GateOps] Error fetching stats:', error);
        res.status(500).json({ error: 'Failed to fetch stats' });
    }
});

export default router;
export { router as gateopsRouter };
