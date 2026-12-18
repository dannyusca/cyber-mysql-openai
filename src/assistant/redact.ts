// src/assistant/redact.ts
// Protección de datos personales (PII) antes de que lleguen a la IA (OpenAI/Gemini).
//  - mode "hide" (por defecto): las columnas sensibles desaparecen del esquema y no se pueden
//    usar en consultas (ni `SELECT *` sobre tablas que las tengan).
//  - mode "mask": se pueden consultar, pero sus valores salen enmascarados.
//  En ambos modos los resultados se limpian: valores de columnas sensibles y patrones sensibles
//  (correos, tarjetas válidas por Luhn, SSN, IPv4) dentro de cualquier texto.
import type { RedactConfig } from "./types";

/** Términos de columnas sensibles (ES/EN). Los de 5+ letras coinciden por subcadena; los cortos, por palabra. */
export const DEFAULT_PII_COLUMNS: readonly string[] = [
  "email", "e_mail", "correo", "phone", "telefono", "celular", "mobile", "whatsapp",
  "password", "passwd", "contrasena", "secret", "token", "api_key", "apikey", "private_key",
  "first_name", "last_name", "full_name", "middle_name", "surname", "apellido", "nombres",
  "address", "direccion", "street", "postal_code", "zip",
  "ssn", "social_security", "identification", "identificacion", "cedula", "passport", "pasaporte", "ruc",
  "dob", "birth", "nacimiento",
  "credit_card", "card_number", "cc_number", "cvv", "iban", "account_number", "cuenta_bancaria",
  "ip_address", "ipaddress", "pwd",
];

/** Estos se ocultan por completo (no se muestra ni una parte). */
const FULL_SECRET = ["password", "passwd", "contrasena", "secret", "token", "api_key", "apikey", "private_key", "cvv", "pwd"];

const EMAIL_RE = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-])[A-Za-z0-9.-]*\.([A-Za-z]{2,})/g;
const SSN_RE = /(?<!\d)\d{3}-\d{2}-(\d{4})(?!\d)/g;
const IPV4_RE = /(?<!\d)(?:\d{1,3}\.){3}(\d{1,3})(?!\d)/g;
const CARD_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;

const norm = (value: string) =>
  String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

function luhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export class Redactor {
  readonly mode: "hide" | "mask";
  private terms: string[];
  private allow: Set<string>;
  private patterns: Array<{ regex: RegExp; replace: string }>;

  constructor(config: RedactConfig | true = {}) {
    const cfg: RedactConfig = config === true ? {} : config;
    this.mode = cfg.mode || "hide";
    this.terms = [...(cfg.defaults === false ? [] : DEFAULT_PII_COLUMNS), ...(cfg.columns || [])].map(norm);
    this.allow = new Set((cfg.allowColumns || []).map(norm));
    this.patterns = (cfg.patterns || []).map((p) => ({
      regex: p.regex.global ? p.regex : new RegExp(p.regex.source, `${p.regex.flags}g`),
      replace: p.replace ?? "***",
    }));
  }

  /** ¿El nombre de la columna parece sensible? */
  isPiiColumn(column: string): boolean {
    const name = norm(column);
    if (this.allow.has(name)) return false;
    const tokens = name.split(/[^a-z0-9]+/).filter(Boolean);
    return this.terms.some((term) => (term.length >= 5 ? name.includes(term) : tokens.includes(term)));
  }

  private maskByColumn(column: string, value: unknown): unknown {
    if (value === null || value === undefined || typeof value === "boolean") return value;
    const name = norm(column);
    const text = typeof value === "string" ? value : String(value);
    if (!text) return value;
    if (FULL_SECRET.some((term) => name.includes(term))) return "[REDACTED]";
    if (EMAIL_RE.test(text)) {
      EMAIL_RE.lastIndex = 0;
      return text.replace(EMAIL_RE, (_m, a: string, b: string, c: string) => `${a}***@${b}***.${c}`);
    }
    EMAIL_RE.lastIndex = 0;
    return text.length <= 6 ? "***" : `${text[0]}***${text.slice(-2)}`;
  }

  /** Enmascara patrones sensibles dentro de un texto cualquiera. */
  maskText(text: string): string {
    let out = text
      .replace(EMAIL_RE, (_m, a: string, b: string, c: string) => `${a}***@${b}***.${c}`)
      .replace(SSN_RE, (_m, last4: string) => `***-**-${last4}`)
      .replace(IPV4_RE, (_m, last: string) => `***.***.***.${last}`)
      .replace(CARD_RE, (m) => {
        const digits = m.replace(/[ -]/g, "");
        return luhn(digits) ? `****-****-****-${digits.slice(-4)}` : m;
      });
    for (const p of this.patterns) out = out.replace(p.regex, p.replace);
    return out;
  }

  /** Limpia filas de resultado (recursivo). */
  redact<T>(value: T, key?: string): T {
    if (value === null || value === undefined) return value;
    if (Array.isArray(value)) return value.map((item) => this.redact(item, key)) as unknown as T;
    if (value instanceof Date || Buffer.isBuffer(value)) return value;
    if (typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = this.redact(v, k);
      return out as T;
    }
    if (key && this.isPiiColumn(key)) return this.maskByColumn(key, value) as T;
    if (typeof value === "string") return this.maskText(value) as T;
    return value;
  }
}
