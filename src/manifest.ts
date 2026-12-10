import { isHostVersion, isName, isObjectPath, isSegment } from "./ids.ts";
import { looksLikePublicKey } from "./signature.ts";

/** The signed `<version>/manifest.json` `tinyui bundle` wrote (tinyui docs/updates.md §1.1), the fields this server checks. */
export interface Manifest {
    pages: string[];
    files: Record<string, string>;
    /** Path inside the version directory → sha256 hex, one entry per file besides `manifest.json`: its keys are the version's files (tinyui docs/updates.md §1). */
    hashes: Record<string, string>;
    name: string;
    publicKey: string;
    version: string;
    createdAt: string;
    hostVersion: string;
    /** The package's strings: language → file path inside the version directory (tinyui docs/build-chain.md §8). */
    i18n?: { default: string; files: Record<string, string> };
    /** Images the pages import, paths inside the version directory; each one is also a key of `hashes` (tinyui docs/build-chain.md §12). */
    assets?: string[];
}

/** Every file of the version besides `manifest.json`: the keys of `hashes`, which [parseManifest] has checked. */
export function payload(manifest: Manifest): string[] {
    return Object.keys(manifest.hashes);
}

/**
 * The first path a version directory cannot hold beside the others: `manifest.json` itself, which the signature covers
 * instead, or a file another path needs as a directory (`pages/home` and `pages/home/x.jsb`).
 */
function clashingPath(paths: string[]): string | undefined {
    if (paths.includes("manifest.json")) return "manifest.json";
    // the manifest is always there as a file, listed or not
    const files = new Set([...paths, "manifest.json"]);
    for (const path of paths) {
        const segments = path.split("/");
        for (let i = 1; i < segments.length; i++) {
            const parent = segments.slice(0, i).join("/");
            if (files.has(parent)) return `both ${parent} and ${path}`;
        }
    }
    return undefined;
}

/** The files the manifest's other fields point at: each page's bytecode, each language's strings, each image. */
function namedFiles(manifest: Manifest): string[] {
    return [
        ...manifest.pages.map((module) => `${manifest.files[module]}.jsb`),
        ...Object.values(manifest.i18n?.files ?? {}),
        ...(manifest.assets ?? []),
    ];
}

/** Throws with a message naming the first field that is not what a bundle carries. */
export function parseManifest(text: string): Manifest {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        throw new Error("manifest.json is not JSON");
    }
    if (typeof raw !== "object" || raw === null) throw new Error("manifest.json is not an object");
    const m = raw as Record<string, unknown>;
    const names = (key: "pages"): string[] => {
        const list = m[key];
        if (!Array.isArray(list) || !list.every((x) => typeof x === "string")) throw new Error(`manifest.json ${key} must list module names`);
        return list as string[];
    };
    const table = (key: "files" | "hashes"): Record<string, string> => {
        const map = m[key];
        if (typeof map !== "object" || map === null || Array.isArray(map) || !Object.values(map).every((v) => typeof v === "string")) throw new Error(`manifest.json ${key} must map ${key === "files" ? "module names" : "paths"} to strings`);
        return map as Record<string, string>;
    };
    const string = (key: keyof Manifest): string => {
        const value = m[key];
        if (typeof value !== "string" || value === "") throw new Error(`manifest.json has no ${key}`);
        return value;
    };
    const manifest: Manifest = {
        pages: names("pages"),
        files: table("files"),
        hashes: table("hashes"),
        name: string("name"),
        publicKey: string("publicKey"),
        version: string("version"),
        createdAt: string("createdAt"),
        hostVersion: string("hostVersion"),
    };
    if (m["i18n"] !== undefined) {
        const i18n = m["i18n"] as Record<string, unknown> | null;
        const files = i18n?.["files"];
        if (typeof i18n !== "object" || i18n === null || typeof i18n["default"] !== "string" || typeof files !== "object" || files === null || !Object.values(files).every((v) => typeof v === "string")) {
            throw new Error("manifest.json i18n must be { default, files: { language: path } }");
        }
        // the runtime falls back to the default language, so it has to be one of the files
        if (!Object.hasOwn(files, i18n["default"])) throw new Error(`manifest.json i18n default ${JSON.stringify(i18n["default"])} has no file`);
        manifest.i18n = { default: i18n["default"], files: files as Record<string, string> };
    }
    if (m["assets"] !== undefined) {
        const assets = m["assets"];
        if (!Array.isArray(assets) || !assets.every((a) => typeof a === "string")) throw new Error("manifest.json assets must list paths inside the version");
        manifest.assets = assets as string[];
    }
    if (!isName(manifest.name)) throw new Error("manifest.json name is not a package name");
    if (!isSegment(manifest.version)) throw new Error("manifest.json version is not a path segment");
    if (!isHostVersion(manifest.hostVersion)) throw new Error("manifest.json hostVersion is not a positive integer");
    if (instant(manifest.createdAt) === null) throw new Error("manifest.json createdAt is not a real YYYY-MM-DDTHH:MM:SSZ instant");
    if (!looksLikePublicKey(manifest.publicKey)) throw new Error("manifest.json publicKey is not a P-256 point");
    const modules = manifest.pages;
    if (new Set(modules).size !== modules.length) throw new Error("manifest.json lists a module twice");
    const assets = manifest.assets ?? [];
    if (new Set(assets).size !== assets.length) throw new Error("manifest.json lists an asset twice");
    if (Object.keys(manifest.files).sort().join("\n") !== [...modules].sort().join("\n")) throw new Error("manifest.json files does not cover exactly the modules in pages");
    for (const path of Object.keys(manifest.hashes)) {
        if (!isObjectPath(path)) throw new Error(`manifest.json hashes lists ${path}, which is not a file path`);
    }
    const clash = clashingPath(Object.keys(manifest.hashes));
    if (clash) throw new Error(`manifest.json hashes lists ${clash}: a version cannot hold that file`);
    const unlisted = namedFiles(manifest).filter((path) => !Object.hasOwn(manifest.hashes, path));
    if (unlisted.length > 0) throw new Error(`manifest.json names ${unlisted.join(", ")}, which hashes does not list; bundle it again with a current tinyui-cli`);
    for (const hash of Object.values(manifest.hashes)) {
        if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("manifest.json hashes must be sha256 hex");
    }
    return manifest;
}

/** Milliseconds of a `YYYY-MM-DDTHH:MM:SSZ` that names a real instant, as `tinyui build` writes it; null otherwise. */
export function instant(value: string): number | null {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return null;
    const ms = Date.parse(value);
    // Date.parse rolls 2026-02-30 over into March: only a round trip proves the fields were in range
    return Number.isNaN(ms) || new Date(ms).toISOString() !== value.replace("Z", ".000Z") ? null : ms;
}
