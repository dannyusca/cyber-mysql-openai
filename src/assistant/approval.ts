// src/assistant/approval.ts
// ¿El mensaje del usuario es SOLO una aprobación? ("sí", "claro", "dale", "ok", "yes", "go ahead"…)
//
// Lo decide el servidor con reglas fijas, nunca la IA: una acción solo se ejecuta si el usuario
// la aprobó con sus palabras. Ante la duda, NO es aprobación (el asistente vuelve a preguntar).

const APPROVE = new Set([
  // es
  "si", "sii", "siii", "claro", "dale", "ok", "okay", "oki", "okey", "listo", "ya", "va", "simon",
  "correcto", "perfecto", "exacto", "excelente", "bien", "estabien", "deuna", "deley", "adelante",
  "confirma", "confirmo", "confirmado", "confirmalo", "procede", "proceda",
  "hazlo", "hagalo", "hagale", "realiza", "realizalo", "registra", "registralo", "guarda", "guardalo",
  "actualiza", "actualizalo", "ingresa", "ingresalo", "aplica", "aplicalo", "ejecuta", "ejecutalo",
  // en
  "yes", "yeah", "yep", "yup", "sure", "confirm", "confirmed", "approve", "approved", "proceed",
  "execute", "apply", "doit", "goahead", "fine", "alright", "right", "affirmative",
]);

// Palabras de cortesía o relleno: se permiten, pero solas no aprueban
const FILLER = new Set([
  "porfavor", "porfa", "nomas", "gracias", "entonces", "pues", "asi", "todo", "todos", "todas",
  "eso", "esto", "lo", "los", "la", "las", "ambos", "ambas", "tambien", "mismo", "y", "muy",
  "please", "thanks", "thank", "you", "it", "that", "this", "all", "then", "and", "now", "so", "just",
]);

const PHRASES: Array<[RegExp, string]> = [
  [/\bpor favor\b/g, "porfavor"],
  [/\besta bien\b/g, "estabien"],
  [/\bde una\b/g, "deuna"],
  [/\bde ley\b/g, "deley"],
  [/\blos dos\b|\blas dos\b/g, "ambos"],
  [/\bgo ahead\b/g, "goahead"],
  [/\bdo it\b/g, "doit"],
];

const MAX_WORDS = 12;

export function normalizeText(text: string): string {
  return String(text || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ.\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function words(text: string): string[] {
  let clean = String(text || "")
    .replace(/👍|👌|✅/g, " ok ")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, " ");
  for (const [pattern, word] of PHRASES) clean = clean.replace(pattern, word);
  return clean.split(/\s+/).filter(Boolean);
}

/**
 * true si TODAS las palabras son de aprobación o cortesía y hay al menos una de aprobación.
 * "sí, hazlo" → true; "sí, pero que sean 3" → false; "claro que no" → false.
 */
export function isApproval(text: string): boolean {
  const list = words(text);
  if (!list.length || list.length > MAX_WORDS) return false;
  return list.some((word) => APPROVE.has(word)) && list.every((word) => APPROVE.has(word) || FILLER.has(word));
}

/** ¿El mensaje es exactamente la frase de confirmación? (sin tildes, mayúsculas ni signos). */
export function matchesPhrase(text: string, phrase: string): boolean {
  return normalizeText(text) === normalizeText(phrase);
}
