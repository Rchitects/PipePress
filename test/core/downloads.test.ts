import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Readable } from "stream";
import {
    HTTPStatus,
    PipePress,
    pipeDownload,
} from "../../src";

describe("pipeDownload", () => {
    it("creates a branded 200 OK download response and preserves the body", () => {
        const response = pipeDownload("hello", "hello.txt");

        expect(response.__pipepressBrand).toBe(true);
        expect(response.status).toBe(HTTPStatus.OK);
        expect(response.body).toBe("hello");
    });

    it("uses the UTF-8 byte length for string bodies", () => {
        const response = pipeDownload("héllo", "message.txt");

        expect(response.headers?.["Content-Length"]).toBe("6");
    });

    it("uses the byte length for Buffer bodies", () => {
        const body = Buffer.from([0, 1, 2, 254, 255]);
        const response = pipeDownload(body, "data.bin");

        expect(response.body).toBe(body);
        expect(response.headers?.["Content-Length"]).toBe("5");
    });

    it("reports a zero length for an empty body", () => {
        expect(pipeDownload("", "empty.txt").headers?.["Content-Length"]).toBe("0");
        expect(pipeDownload(Buffer.alloc(0), "empty.bin").headers?.["Content-Length"]).toBe("0");
    });

    it.each([
        ["report.csv", "text/csv; charset=utf-8"],
        ["metadata.json", "application/json; charset=utf-8"],
        ["notes.txt", "text/plain; charset=utf-8"],
        ["document.pdf", "application/pdf"],
        ["archive.zip", "application/zip"],
    ])("infers %s content type", (filename, contentType) => {
        expect(pipeDownload("data", filename).contentType).toBe(contentType);
    });

    it("matches extensions case-insensitively", () => {
        expect(pipeDownload("{}", "DATA.JSON").contentType).toBe("application/json; charset=utf-8");
        expect(pipeDownload("text", "NOTES.TxT").contentType).toBe("text/plain; charset=utf-8");
    });

    it("falls back to an octet stream for unknown or missing extensions", () => {
        expect(pipeDownload("data", "archive.unknown").contentType).toBe("application/octet-stream");
        expect(pipeDownload("data", "README").contentType).toBe("application/octet-stream");
        expect(pipeDownload("data", "trailing.").contentType).toBe("application/octet-stream");
    });

    it("uses the configured content type instead of filename inference", () => {
        expect(pipeDownload("{}", "data.json", { contentType: "application/vnd.example+json" }).contentType)
            .toBe("application/vnd.example+json");
    });

    it("uses no-store caching by default", () => {
        expect(pipeDownload("data", "data.txt").headers?.["Cache-Control"]).toBe("no-store");
    });

    it("uses private cache headers when caching is enabled", () => {
        expect(pipeDownload("data", "data.txt", { cache: true }).headers?.["Cache-Control"])
            .toBe("private, max-age=3600");
    });

    it("always disables MIME sniffing", () => {
        expect(pipeDownload("data", "data.txt").headers?.["X-Content-Type-Options"]).toBe("nosniff");
    });

    it("creates a safe ASCII filename and a UTF-8 filename parameter", () => {
        const response = pipeDownload("data", "résumé \"draft\".txt");

        expect(response.headers?.["Content-Disposition"]).toBe(
            'attachment; filename="r_sum_ _draft_.txt"; filename*=UTF-8\'\'r%C3%A9sum%C3%A9%20%22draft%22.txt'
        );
    });

    it("sanitizes backslashes and quotes in the ASCII filename", () => {
        const response = pipeDownload("data", 'report\\"name.txt');

        expect(response.headers?.["Content-Disposition"]).toContain(
            'filename="report__name.txt"'
        );
    });

    it("encodes parentheses in the UTF-8 filename parameter", () => {
        const response = pipeDownload("data", "report (1).txt");

        expect(response.headers?.["Content-Disposition"]).toContain(
            "filename*=UTF-8''report%20%281%29.txt"
        );
    });
});

describe("pipeDownload integration", () => {
    let app: PipePress;

    beforeAll(() => {
        app = new PipePress();
        app.get("/download-text", async () => pipeDownload("héllo", "héllo.txt"));
        app.get("/download-buffer", async () => pipeDownload(Buffer.from([0, 1, 2, 3]), "bytes.bin"));
        app.get("/download-cache", async () => pipeDownload("data", "data.csv", { cache: true }));
        app.get("/download-stream", async () =>
            Readable.from(["first ", "second ", Buffer.from("chunk")])
        );
        app.build();
    });

    afterAll(() => {
        app.close();
    });

    it("serves a downloaded text body with the correct status and headers", async () => {
        const response = await app.inject({ method: "GET", url: "/download-text" });

        expect(response.statusCode).toBe(200);
        expect(response.text()).toBe("héllo");
        expect(response.headers["content-type"]).toBe("text/plain; charset=utf-8");
        expect(response.headers["content-disposition"]).toContain("filename*=UTF-8''h%C3%A9llo.txt");
        expect(response.headers["x-content-type-options"]).toBe("nosniff");
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.headers["content-length"]).toBe("6");
    });

    it("serves binary buffers unchanged", async () => {
        const response = await app.inject({ method: "GET", url: "/download-buffer" });

        expect(response.statusCode).toBe(200);
        expect(response.raw()).toEqual(Buffer.from([0, 1, 2, 3]));
        expect(response.headers["content-type"]).toBe("application/octet-stream");
        expect(response.headers["content-length"]).toBe("4");
    });

    it("streams readable data unchanged", async () => {
        const response = await app.inject({ method: "GET", url: "/download-stream" });

        expect(response.statusCode).toBe(200);
        expect(response.raw()).toEqual(Buffer.from("first second chunk"));
        expect(response.headers["content-type"]).toBe("application/octet-stream");
    });

    it("applies cache options in real responses", async () => {
        const response = await app.inject({ method: "GET", url: "/download-cache" });

        expect(response.headers["cache-control"]).toBe("private, max-age=3600");
        expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
    });
});
