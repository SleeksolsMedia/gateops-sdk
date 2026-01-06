import axios from 'axios';
import { getPanelUrl, SDK_DEFAULTS } from './config';
import { TrafficLog, EndpointInfo, VerifyResponse, LogSubmitResponse } from './types';

/**
 * Panel Sync Module
 * 
 * Handles communication with the GateOps Panel API.
 */

/**
 * Verify credentials with the Panel
 */
export async function verifyCredentials(
    username: string,
    apiKey: string
): Promise<VerifyResponse> {
    try {
        const response = await axios.post<VerifyResponse>(
            getPanelUrl('VERIFY'),
            { username },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'x-gateops-username': username,
                    'x-gateops-api-key': apiKey
                },
                timeout: 10000
            }
        );

        return response.data;
    } catch (error) {
        if (axios.isAxiosError(error)) {
            if (error.response?.status === 401) {
                return {
                    success: false,
                    message: 'Invalid credentials'
                };
            }
            return {
                success: false,
                message: error.message
            };
        }
        return {
            success: false,
            message: 'Connection failed'
        };
    }
}

/**
 * Send logs to the Panel
 */
export async function sendLogs(
    logs: TrafficLog[],
    username: string,
    apiKey: string,
    retryCount: number = 0
): Promise<LogSubmitResponse> {
    try {
        const response = await axios.post<LogSubmitResponse>(
            getPanelUrl('LOGS'),
            {
                logs: logs.map(log => ({
                    ...log,
                    created_at: log.created_at instanceof Date
                        ? log.created_at.toISOString()
                        : log.created_at
                }))
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'x-gateops-username': username,
                    'x-gateops-api-key': apiKey
                },
                timeout: 15000
            }
        );

        return response.data;
    } catch (error) {
        // Retry with exponential backoff
        if (retryCount < SDK_DEFAULTS.MAX_RETRY_ATTEMPTS) {
            const delay = SDK_DEFAULTS.RETRY_DELAY_BASE * Math.pow(2, retryCount);
            await sleep(delay);
            return sendLogs(logs, username, apiKey, retryCount + 1);
        }

        if (axios.isAxiosError(error)) {
            return {
                success: false,
                received: 0,
                message: error.message
            };
        }

        return {
            success: false,
            received: 0,
            message: 'Failed to send logs'
        };
    }
}

/**
 * Send discovered endpoints to the Panel
 */
export async function sendEndpoints(
    routes: EndpointInfo[],
    username: string,
    apiKey: string
): Promise<boolean> {
    try {
        await axios.post(
            getPanelUrl('ENDPOINTS'),
            {
                endpoints: routes.map(r => ({
                    path: r.path,
                    method: r.method,
                    detected_schema: r.detected_schema,
                    middleware_names: r.middleware_names,
                    last_seen: r.last_seen instanceof Date
                        ? r.last_seen.toISOString()
                        : r.last_seen
                }))
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'x-gateops-username': username,
                    'x-gateops-api-key': apiKey
                },
                timeout: 10000
            }
        );

        return true;
    } catch (error) {
        console.warn('[GateOps] Failed to send endpoints to Panel:',
            axios.isAxiosError(error) ? error.message : error
        );
        return false;
    }
}

/**
 * Send heartbeat to Panel
 */
export async function sendHeartbeat(
    username: string,
    apiKey: string
): Promise<{ mode?: string }> {
    try {
        const response = await axios.post<{ mode?: string }>(
            getPanelUrl('HEARTBEAT'),
            {
                timestamp: new Date().toISOString(),
                sdkVersion: require('../package.json').version
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'x-gateops-username': username,
                    'x-gateops-api-key': apiKey
                },
                timeout: 5000
            }
        );

        return response.data;
    } catch {
        return {};
    }
}

/**
 * Register database connection with Panel
 */
export async function registerDatabase(
    connectionString: string,
    username: string,
    apiKey: string
): Promise<{ success: boolean; status?: string; message?: string }> {
    try {
        const response = await axios.post(
            getPanelUrl('REGISTER_DATABASE'),
            {
                connectionString,
                sdkVersion: require('../package.json').version
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'x-gateops-username': username,
                    'x-gateops-api-key': apiKey
                },
                timeout: 10000
            }
        );

        return response.data;
    } catch (error) {
        if (axios.isAxiosError(error)) {
            return { success: false, message: error.message };
        }
        return { success: false, message: 'Failed to register database' };
    }
}

/**
 * Get SDK mode from Panel
 */
export async function getMode(
    username: string,
    apiKey: string
): Promise<{ mode: string; status: string }> {
    try {
        const response = await axios.get<{ mode: string; status: string }>(
            getPanelUrl('MODE'),
            {
                headers: {
                    'x-gateops-username': username,
                    'x-gateops-api-key': apiKey
                },
                timeout: 5000
            }
        );

        return response.data;
    } catch {
        return { mode: 'pending', status: 'unknown' };
    }
}

/**
 * Sleep helper
 */
function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
