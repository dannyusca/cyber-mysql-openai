// src/assistant/version.ts
// Versión del paquete, leída de su package.json (así nunca queda desactualizada en el saludo MCP).
import { readFileSync } from "fs";
import { join } from "path";

function readVersion(): string {
  try {
    // dist/assistant/ (o src/assistant/) -> raíz del paquete
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8"));
    return pkg?.name === "cyber-mysql-openai" && typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const PACKAGE_VERSION = readVersion();
