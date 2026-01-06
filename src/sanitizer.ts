import { SENSITIVE_PATTERNS, SDK_DEFAULTS } from './config';

/**
 * Sanitize data by redacting sensitive fields
 * 
 * - Recursively traverses objects and arrays
 * - Redacts fields matching sensitive patterns
 * - Masks credit card numbers and SSNs
 * - Truncates large payloads
 */
export function sanitize(
    data: unknown,
    maxSize: number = SDK_DEFAULTS.MAX_BODY_SIZE,
    customFields: string[] = []
): unknown {
    if (data === null || data === undefined) {
        return data;
    }

    // Combine default and custom sensitive fields
    const sensitiveFields = [
        ...SENSITIVE_PATTERNS.FIELD_NAMES,
        ...customFields.map(f => f.toLowerCase())
    ];

    // Deep clone and sanitize
    const sanitized = deepSanitize(data, sensitiveFields);

    // Convert to string to check size
    const jsonString = JSON.stringify(sanitized);

    // Truncate if too large
    if (jsonString.length > maxSize) {
        return {
            _truncated: true,
            _originalSize: jsonString.length,
            _message: `Payload exceeded ${maxSize} bytes, truncated`,
            _preview: jsonString.substring(0, 500) + '...'
        };
    }

    return sanitized;
}

/**
 * Deep sanitize an object/array recursively
 */
function deepSanitize(data: unknown, sensitiveFields: string[]): unknown {
    // Handle primitives
    if (typeof data !== 'object' || data === null) {
        // Check string values for patterns
        if (typeof data === 'string') {
            return sanitizeString(data);
        }
        return data;
    }

    // Handle arrays
    if (Array.isArray(data)) {
        return data.map(item => deepSanitize(item, sensitiveFields));
    }

    // Handle objects
    const result: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(data)) {
        const lowerKey = key.toLowerCase();

        // Check if this field should be redacted
        if (sensitiveFields.some(field => lowerKey.includes(field))) {
            result[key] = SENSITIVE_PATTERNS.REDACTED;
        } else if (typeof value === 'object' && value !== null) {
            // Recursively sanitize nested objects/arrays
            result[key] = deepSanitize(value, sensitiveFields);
        } else if (typeof value === 'string') {
            // Check string values for patterns
            result[key] = sanitizeString(value);
        } else {
            result[key] = value;
        }
    }

    return result;
}

/**
 * Sanitize a string value by replacing sensitive patterns
 */
function sanitizeString(value: string): string {
    let sanitized = value;

    // Replace credit card numbers
    sanitized = sanitized.replace(
        SENSITIVE_PATTERNS.VALUE_PATTERNS.CREDIT_CARD,
        SENSITIVE_PATTERNS.MASKED_CARD
    );

    // Replace SSN patterns
    sanitized = sanitized.replace(
        SENSITIVE_PATTERNS.VALUE_PATTERNS.SSN,
        SENSITIVE_PATTERNS.REDACTED
    );

    return sanitized;
}

/**
 * Safely stringify an object, handling circular references
 */
export function safeStringify(obj: unknown, maxSize?: number): string | undefined {
    if (obj === undefined || obj === null) {
        return undefined;
    }

    try {
        const seen = new WeakSet();
        const result = JSON.stringify(obj, (key, value) => {
            // Handle circular references
            if (typeof value === 'object' && value !== null) {
                if (seen.has(value)) {
                    return '[Circular]';
                }
                seen.add(value);
            }
            // Handle BigInt
            if (typeof value === 'bigint') {
                return value.toString();
            }
            // Handle functions
            if (typeof value === 'function') {
                return '[Function]';
            }
            return value;
        });

        // Truncate if needed
        if (maxSize && result.length > maxSize) {
            return result.substring(0, maxSize) + '...[truncated]';
        }

        return result;
    } catch (error) {
        return '[Unable to stringify]';
    }
}

/**
 * Extract safe headers (remove sensitive ones)
 */
export function sanitizeHeaders(
    headers: Record<string, string | string[] | undefined>
): Record<string, string | string[] | undefined> {
    const sensitiveHeaders = [
        'authorization',
        'cookie',
        'set-cookie',
        'x-api-key',
        'x-auth-token',
        'x-access-token',
        'proxy-authorization'
    ];

    const result: Record<string, string | string[] | undefined> = {};

    for (const [key, value] of Object.entries(headers)) {
        if (sensitiveHeaders.includes(key.toLowerCase())) {
            result[key] = SENSITIVE_PATTERNS.REDACTED;
        } else {
            result[key] = value;
        }
    }

    return result;
}
