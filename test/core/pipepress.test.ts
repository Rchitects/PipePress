import fs from "fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PipePress } from "../../src";
import net from "net";
import type { PipeCORSConfig } from "../../src/core/models";

/*** variables ***/
let port = 0;
let app: PipePress;

/*** helper functions ***/
function uploadFile(path: string, filename: string, fileSize: number = 500 * 1024) {
    /* create file data */
    const fileDataRaw = "x".repeat(fileSize);
    const form = new FormData();
    form.append(filename, new Blob([Buffer.from(fileDataRaw)]), `${filename}.txt`);

    return fetch(`http://localhost:${port}${path}`, {
        method: 'POST',
        body: form
    });
}
async function sleep(timeMs: number) {
    return new Promise<void>((res) => setTimeout(res, timeMs));
}
function createCorsTestApp(cors: PipeCORSConfig, methods: Array<'GET' | 'POST'> = ['GET']) {
    const corsApp = new PipePress({ cors });
    if (methods.includes('GET')) {
        corsApp.get('/resource', async () => ({ success: true }));
    }
    if (methods.includes('POST')) {
        corsApp.post('/resource', async () => ({ success: true }));
    }
    corsApp.build();
    return corsApp;
}
function runCorsStage(
    app: PipePress,
    request: { method: 'GET' | 'OPTIONS'; origin?: string; headers?: Record<string, string> }
) {
    const responseHeaders = new Map<string, string>();
    const ctx = {
        req: {
            method: request.method,
            headers: {
                ...request.headers,
                ...(request.origin === undefined ? {} : { origin: request.origin })
            }
        },
        res: {
            setHeader: (name: string, value: string) => responseHeaders.set(name, value)
        }
    };

    (app as any)._corsStageHandler(ctx, '/resource');
    return Object.fromEntries(responseHeaders);
}

/*** mocking ***/
vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    const mockUnlink = vi.fn();

    return {
        ...actual,
        unlink: mockUnlink,
        default: {
            ...actual,
            unlink: mockUnlink
        }
    };
});

describe('PipePress basic functions', () => {
    beforeAll(async () => {
        app = new PipePress({
            cors: { preflight: 'auto' }
        });

        /* route with mandorty file */
        app.post('/file-mandatory', {
            files: { avatar: { required: true } }
        }, async (ctx) => {
            return { success: true };
        });
        /* route with error */
        app.get('/error', async (ctx) => {
            throw new Error('Ill always be a failure!');
        });

        /* create server */
        app.build();
        port = await app.listen(0);
    });

    afterAll(() => {
        app.close();
    });

    it('should trigger a failure while unlinking uploaded files', async () => {
        /* mockup unlink */
        const mockErr = new Error('Disk Error');
        vi.mocked(fs.unlink).mockImplementation((path, cb) => {
            if (typeof cb === 'function') {
                cb(mockErr);
            }
        });

        /* create async handler for error */
        const errPromise = new Promise((res, rej) => {
            const timer = setTimeout(() => {
                rej(new Error('Timeout: Error was not triggered after 2secs'));
            }, 2000);

            app.once('unlink_failed', (path, err) => {
                clearTimeout(timer);
                res(err);
            });
        });

        /* http call to trigger error */
        const res = await uploadFile('/file-mandatory', 'avatar');

        // const resData = await res.json();
        // console.log(resData);

        /* wait for error promise */
        const emittedError = await errPromise;

        expect(emittedError).toBe(mockErr);

        /* restore */
        vi.restoreAllMocks();
    });

    it('should trigger a failure while handle pipe errors', async () => {
        /* mock pipepress _sendReponse */
        const mockErr = new Error('Cant handle the errors');
        const sendRespMock = vi.spyOn(app as any, '_sendResponse').mockImplementation(() => { throw mockErr });

        /* setup error handler */
        const errPromise = new Promise((res, rej) => {
            const timer = setTimeout(() => {
                rej(new Error('Timeout: Error was not triggered after 2secs'));
            }, 2000);

            app.once('unable_to_response', (err) => {
                clearTimeout(timer);
                res(err);
            });
        });

        /* call endpoint */
        try {
            const res = await fetch(`http://localhost:${port}/error`);
        }
        catch (e) { /* fetch will fail */ }
        const emittedError = await errPromise;

        expect(sendRespMock).toHaveBeenCalled();
        expect(emittedError).toBe(mockErr);
    });

    it('should trigger client error due to invalid http data', async () => {
        const waitFor = new Promise((res) => {
            app.on('clientError', (err) => {
                res(err);
            });
        })

        const client = net.connect({ port: port }, () => {
            client.write('THIS IS NOT HTTP');
        });

        let err = await waitFor;
        expect((err as any).code).toBe('HPE_INVALID_METHOD')
    });

    it('should fail to start the server', async () => {
        /* create a new app with the same port, which should fail */
        const app2 = new PipePress();
        app2.build();

        await expect(() => app2.listen(port)).rejects.toThrowError('EADDRINUSE');
    });
});

describe('_corsStageHandler', () => {
    it('does not set CORS headers when the request origin is not allowed or missing', () => {
        const corsApp = createCorsTestApp({ origin: 'https://allowed.example' });

        expect(runCorsStage(corsApp, {
            method: 'GET',
            origin: 'https://other.example'
        })).toEqual({});
        expect(runCorsStage(corsApp, { method: 'GET' })).toEqual({});
    });

    it('sets origin and exposure headers on regular requests without preflight headers', () => {
        const corsApp = createCorsTestApp({
            origin: 'https://allowed.example',
            credentials: true,
            exposedHeaders: ['X-Request-Id']
        });

        expect(runCorsStage(corsApp, {
            method: 'GET',
            origin: 'https://allowed.example'
        })).toEqual({
            'Access-Control-Allow-Origin': 'https://allowed.example',
            'Access-Control-Allow-Credentials': 'true',
            'Access-Control-Expose-Headers': 'X-Request-Id',
            'Vary': 'Origin'
        });
    });

    it('uses configured preflight methods and headers without varying wildcard origins', () => {
        const corsApp = createCorsTestApp({
            origin: '*',
            methods: ['GET', 'POST'],
            allowedHeaders: ['X-Token'],
            maxAge: 120
        });

        expect(runCorsStage(corsApp, {
            method: 'OPTIONS',
            origin: 'https://client.example'
        })).toEqual({
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST',
            'Access-Control-Allow-Headers': 'X-Token',
            'Access-Control-Max-Age': '120'
        });
    });

    it('reflects requested preflight headers and varies by origin, request headers and method', () => {
        const corsApp = createCorsTestApp({
            origin: /^https:\/\/client\.example$/,
            allowedHeaders: [],
            maxAge: 300
        }, ['GET', 'POST']);

        expect(runCorsStage(corsApp, {
            method: 'OPTIONS',
            origin: 'https://client.example',
            headers: { 'access-control-request-headers': 'X-Token, Content-Type' }
        })).toEqual({
            'Access-Control-Allow-Origin': 'https://client.example',
            'Access-Control-Allow-Methods': 'GET, OPTIONS, POST',
            'Access-Control-Allow-Headers': 'X-Token, Content-Type',
            'Access-Control-Max-Age': '300',
            'Vary': 'Origin, Access-Control-Request-Headers, Access-Control-Request-Method'
        });
    });
});