/*** imports ***/
import { IncomingMessage, ServerResponse } from "http";
import { DownloadOptions, HTTPContentType, HTTPStatus, MIME_TYPES, PipeResponse, SetCookieOptions } from "./models.js";

/*** functions ***/
export function isContentType(source: string, ofType: HTTPContentType): boolean {
    return source.toString().includes(ofType);
}
export function fastUUID(time: number = Date.now()) {
    const tsHex = time.toString(16).padStart(12, "0");
    const randHex = Math.floor(Math.random() * 0xFFFFFF).toString(16).padStart(6, "0");
    return tsHex + randHex; /* always 18 characters long -- 12 from timestamp, 6 from random */
}
export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
export function getIP(req: IncomingMessage): string {
    const forwardedFor = req.headers['x-forwarded-for'];

    if (forwardedFor && typeof forwardedFor === 'string') {
        const ips = forwardedFor.split(',');
        return ips[0].trim();
    }

    return req.socket.remoteAddress || 'unknown';
}
export function isPipeResponse(value: unknown): value is PipeResponse {
    return (
        typeof value === 'object' &&
        value !== null &&
        (value as { __pipepressBrand?: unknown }).__pipepressBrand === true
    );
}
type PipeResponseInput<Body = unknown> = Omit<PipeResponse<Body>, '__pipepressBrand'>;
export function pipeResponse<Body = undefined>(opts: PipeResponseInput<Body>): PipeResponse<Body> {
    return {
        __pipepressBrand: true,
        ...opts,
    };
}
export function redirect(location: string, status: 301 | 302 | 303 | 307 | 308 = HTTPStatus.FOUND): PipeResponse<undefined> {
    return pipeResponse({
        status,
        headers: { Location: location }
    });
}
export function isArray<T>(val: T | T[]): val is T[] {
    return Array.isArray(val);
}
/**
 * 
 * DOWNLOAD
 */
function contentDisposition(filename: string): string {
    const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
    const utf8 = encodeURIComponent(filename).replace(
        /['()*]/g,
        (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
    );
    return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
export function pipeDownload<Body extends string | Buffer>(
    body: Body,
    fileName: string,
    options: DownloadOptions = {}
): PipeResponse<Body> {
    /* get extenstion */
    const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';

    /* get size */
    const size = typeof body === 'string' || Buffer.isBuffer(body)
        ? Buffer.byteLength(body)
        : undefined;

    /* create headers */
    const headers: Record<string, string> = {
        'Content-Disposition': contentDisposition(fileName),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': options.cache ? 'private, max-age=3600' : 'no-store',
    }
    if (size !== undefined) {
        headers['Contennt-Length'] = String(size);
    }

    /* create response */
    return pipeResponse({
        status: HTTPStatus.OK,
        body,
        contentType: options.contentType ?? MIME_TYPES[ext] ?? 'application/octet-stream',
        headers
    });
}

/**
 * COOKIES
 */
// RFC 6265 + RFC 2616 token: ASCII printable, ohne Separatoren
const INVALID_COOKIE_NAME = /[^\x21\x23-\x27\x2A\x2B\x2D\x2E\x30-\x39\x41-\x5A\x5E-\x7A\x7C\x7E]/;

export function serializeCookie(name: string, value: string, opts: SetCookieOptions = {}): string {
    if (!name || INVALID_COOKIE_NAME.test(name)) {
        throw new TypeError(`Invalid cookie name: "${name}"`);
    }
    let str = `${name}=${encodeURIComponent(value)}`;

    if (opts.maxAge !== undefined) str += `; Max-Age=${Math.trunc(opts.maxAge)}`;
    if (opts.expires) str += `; Expires=${opts.expires.toUTCString()}`;
    str += `; Path=${opts.path ?? '/'}`;
    if (opts.domain) str += `; Domain=${opts.domain}`;
    if (opts.secure) str += `; Secure`;
    if (opts.httpOnly) str += `; HttpOnly`;
    if (opts.sameSite) str += `; SameSite=${opts.sameSite}`;
    if (opts.partitioned) str += `; Partitioned`;

    return str;
}

export function setCookie(res: ServerResponse, name: string, value: string, opts: SetCookieOptions = {}): void {
    const serialized = serializeCookie(name, value, opts);
    const existing = res.getHeader('Set-Cookie');
    if (Array.isArray(existing)) {
        res.setHeader('Set-Cookie', [...existing, serialized]);
    } else if (typeof existing === 'string') {
        res.setHeader('Set-Cookie', [existing, serialized]);
    } else {
        res.setHeader('Set-Cookie', serialized);
    }
}
export function clearCookie(res: ServerResponse, name: string, opts: Omit<SetCookieOptions, 'maxAge' | 'expires'> = {}): void {
    /* clear a cookie by setting maxAge and expires */
    setCookie(res, name, '', {
        ...opts,
        maxAge: 0,
        expires: new Date(0),
    });
}