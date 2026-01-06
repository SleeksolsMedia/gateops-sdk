import { Express, Router } from 'express';
import { getAdapter } from './db';
import { EndpointInfo, RouteLayer, ExpressApp } from './types';

/**
 * Route Scanner - Discovery Engine
 * 
 * Scans Express app router stack to extract all registered routes.
 * Runs on app startup to populate the endpoints table.
 */

/**
 * Scan all routes from an Express app
 */
export function scanRoutes(app: Express | ExpressApp): EndpointInfo[] {
    const routes: EndpointInfo[] = [];

    const expressApp = app as ExpressApp;

    if (!expressApp._router) {
        console.warn('[GateOps] No router found on app. Routes will be discovered on first request.');
        return routes;
    }

    // Traverse the router stack
    traverseStack(expressApp._router.stack, '', routes);

    return routes;
}

/**
 * Recursively traverse router stack to extract routes
 */
function traverseStack(
    stack: RouteLayer[],
    basePath: string,
    routes: EndpointInfo[]
): void {
    for (const layer of stack) {
        if (layer.route) {
            // This is a route layer
            const routePath = joinPaths(basePath, layer.route.path);
            const methods = Object.keys(layer.route.methods)
                .filter(m => layer.route!.methods[m])
                .map(m => m.toUpperCase());

            // Get middleware names from route stack
            const middlewareNames = layer.route.stack
                .map(l => l.name)
                .filter(n => n && n !== '<anonymous>');

            for (const method of methods) {
                routes.push({
                    path: normalizePath(routePath),
                    method,
                    middleware_names: JSON.stringify(middlewareNames),
                    last_seen: new Date()
                });
            }
        } else if (layer.name === 'router' && layer.handle) {
            // This is a nested router
            const routerPath = getLayerPath(layer);
            const nestedRouter = layer.handle as Router & { stack?: RouteLayer[] };

            if (nestedRouter.stack) {
                traverseStack(
                    nestedRouter.stack,
                    joinPaths(basePath, routerPath),
                    routes
                );
            }
        }
    }
}

/**
 * Get the path from a router layer
 */
function getLayerPath(layer: RouteLayer): string {
    if (layer.path) {
        return layer.path;
    }

    // Extract path from regexp
    if (layer.regexp) {
        const match = layer.regexp.toString().match(/^\/\^(.*?)\\\//);
        if (match) {
            return match[1].replace(/\\\//g, '/');
        }
    }

    return '';
}

/**
 * Join path segments
 */
function joinPaths(base: string, path: string): string {
    if (!base) return path;
    if (!path) return base;

    const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;

    return normalizedBase + normalizedPath;
}

/**
 * Normalize a path (handle params, etc.)
 */
function normalizePath(path: string): string {
    // Replace Express param patterns like :id with {id}
    return path.replace(/:(\w+)/g, '{$1}');
}

/**
 * Sync discovered routes to database using adapter
 */
export async function syncRoutesToDatabase(routes: EndpointInfo[]): Promise<void> {
    try {
        const adapter = await getAdapter();

        for (const route of routes) {
            await adapter.upsertEndpoint({
                path: route.path,
                method: route.method,
                middleware_names: route.middleware_names,
                last_seen: route.last_seen
            });
        }
    } catch (error) {
        console.error('[GateOps] Failed to sync routes to database:', error);
    }
}

/**
 * Update endpoint schema based on observed request/response
 */
export async function updateEndpointSchema(
    path: string,
    method: string,
    reqSchema: unknown,
    resSchema: unknown
): Promise<void> {
    try {
        const adapter = await getAdapter();

        const schema = {
            request: reqSchema,
            response: resSchema,
            inferredAt: new Date().toISOString()
        };

        await adapter.upsertEndpoint({
            path,
            method,
            detected_schema: JSON.stringify(schema),
            last_seen: new Date()
        });
    } catch (error) {
        console.error(`[GateOps] Failed to update schema for ${method} ${path}:`, error);
    }
}

/**
 * Get all endpoints from database
 */
export async function getEndpointsFromDb(): Promise<EndpointInfo[]> {
    try {
        const adapter = await getAdapter();
        const rows = await adapter.getEndpoints();

        return rows.map(row => ({
            id: row.id as number,
            path: row.path,
            method: row.method,
            detected_schema: row.detected_schema || undefined,
            middleware_names: row.middleware_names || undefined,
            last_seen: row.last_seen
        }));
    } catch (error) {
        console.error('[GateOps] Failed to get endpoints:', error);
        return [];
    }
}
