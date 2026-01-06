import * as fs from 'fs';
import * as path from 'path';
import { SDK_DEFAULTS } from '../config';
import { TrafficLog, BufferState } from '../types';

const BUFFER_VERSION = '1.0.0';

/**
 * Get the buffer file path
 */
function getBufferFilePath(): string {
    return path.join(process.cwd(), SDK_DEFAULTS.BUFFER_FILE_PATH);
}

/**
 * Save buffer to disk for crash recovery
 */
export function saveToDisk(logs: TrafficLog[]): boolean {
    if (logs.length === 0) {
        return true;
    }

    try {
        const filePath = getBufferFilePath();
        const dir = path.dirname(filePath);

        // Ensure directory exists
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const state: BufferState = {
            logs,
            savedAt: new Date().toISOString(),
            version: BUFFER_VERSION
        };

        fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf-8');
        return true;
    } catch (error) {
        console.error('[GateOps] Failed to save buffer to disk:', error);
        return false;
    }
}

/**
 * Load buffer from disk (for crash recovery)
 */
export function loadFromDisk(): TrafficLog[] {
    try {
        const filePath = getBufferFilePath();

        if (!fs.existsSync(filePath)) {
            return [];
        }

        const content = fs.readFileSync(filePath, 'utf-8');
        const state: BufferState = JSON.parse(content);

        // Validate version compatibility
        if (state.version !== BUFFER_VERSION) {
            console.warn('[GateOps] Buffer file version mismatch, skipping recovery');
            clearDiskBuffer();
            return [];
        }

        // Convert date strings back to Date objects
        const logs = state.logs.map(log => ({
            ...log,
            created_at: new Date(log.created_at)
        }));

        console.log(`[GateOps] Recovered ${logs.length} logs from disk buffer`);
        return logs;
    } catch (error) {
        console.error('[GateOps] Failed to load buffer from disk:', error);
        return [];
    }
}

/**
 * Clear the disk buffer file
 */
export function clearDiskBuffer(): boolean {
    try {
        const filePath = getBufferFilePath();

        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }

        return true;
    } catch (error) {
        console.error('[GateOps] Failed to clear disk buffer:', error);
        return false;
    }
}

/**
 * Check if a disk buffer exists
 */
export function hasDiskBuffer(): boolean {
    return fs.existsSync(getBufferFilePath());
}
