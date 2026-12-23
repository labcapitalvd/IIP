export interface QuestionExampleRow {
  label?: string;
  value: string;
}

export interface QuestionExample {
  rows: QuestionExampleRow[];
}

export interface QuestionHelpData {
  enfoque: string;
  microHelp: string;
  examples: QuestionExample[];
}

const SECTION_HEADER_RE = /^(Enfoque|Microayuda|Ejemplo\s+\d+)\s*:$/i;

/**
 * Parsea `question.help_text` (string almacenado en `helper` del backend) en:
 * - `enfoque`: explicación de qué busca evaluar la pregunta
 * - `microHelp`: instrucción operativa breve (ej. "Seleccione todas las que apliquen")
 * - `examples`: lista estructurada de ejemplos con filas `Campo: Valor`
 *
 * Mantiene compatibilidad total con textos legados planos (los trata como `microHelp`).
 */
export function parseQuestionHelp(raw?: string | null): QuestionHelpData {
  const text = (raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return { enfoque: '', microHelp: '', examples: [] };

  const lines = text.split('\n');
  const hasStructuredHeader = lines.some((l) => SECTION_HEADER_RE.test(l.trim()));
  if (!hasStructuredHeader) {
    return { enfoque: '', microHelp: text, examples: [] };
  }

  let mode: 'none' | 'enfoque' | 'microHelp' | 'example' = 'none';
  const enfoqueLines: string[] = [];
  const microHelpLines: string[] = [];
  const examples: QuestionExample[] = [];
  let currentRows: QuestionExampleRow[] = [];

  const flushExample = () => {
    if (currentRows.length > 0) {
      examples.push({ rows: currentRows });
      currentRows = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^Enfoque\s*:$/i.test(trimmed)) {
      flushExample();
      mode = 'enfoque';
      continue;
    }
    if (/^Microayuda\s*:$/i.test(trimmed)) {
      flushExample();
      mode = 'microHelp';
      continue;
    }
    if (/^Ejemplo\s+\d+\s*:$/i.test(trimmed)) {
      flushExample();
      mode = 'example';
      continue;
    }

    if (mode === 'enfoque') {
      enfoqueLines.push(rawLine);
    } else if (mode === 'microHelp') {
      microHelpLines.push(rawLine);
    } else if (mode === 'example') {
      if (!trimmed) continue;
      const itemText = trimmed.startsWith('- ') ? trimmed.slice(2).trim() : trimmed;
      if (itemText.endsWith(':')) {
        currentRows.push({
          label: itemText.slice(0, -1).trim(),
          value: '',
        });
      } else {
        const colonIdx = itemText.indexOf(': ');
        if (colonIdx > 0 && colonIdx <= 90) {
          currentRows.push({
            label: itemText.slice(0, colonIdx).trim(),
            value: itemText.slice(colonIdx + 2).trim(),
          });
        } else {
          currentRows.push({ value: itemText });
        }
      }
    }
  }
  flushExample();

  return {
    enfoque: enfoqueLines.join('\n').trim(),
    microHelp: microHelpLines.join('\n').trim(),
    examples,
  };
}

/** Serializa la estructura de ayuda en un string legible compatible con el campo `helper` del backend. */
export function serializeQuestionHelp(data: QuestionHelpData): string {
  const parts: string[] = [];
  const enfoque = data.enfoque.trim();
  const microHelp = data.microHelp.trim();

  if (enfoque) {
    parts.push(`Enfoque:\n${enfoque}`);
  }
  if (microHelp) {
    parts.push(`Microayuda:\n${microHelp}`);
  }

  const validExamples = data.examples
    .map((ex) => ({
      rows: ex.rows
        .map((r) => ({ label: r.label?.trim() || undefined, value: r.value.trim() }))
        .filter((r) => r.label || r.value),
    }))
    .filter((ex) => ex.rows.length > 0);

  // Si solo hay microayuda (caso legado), guardarla plana para no inflar textos simples.
  if (!enfoque && validExamples.length === 0) {
    return microHelp;
  }

  validExamples.forEach((ex, idx) => {
    const rowLines = ex.rows.map((r) =>
      r.label ? (r.value ? `- ${r.label}: ${r.value}` : `- ${r.label}:`) : `- ${r.value}`
    );
    parts.push(`Ejemplo ${idx + 1}:\n${rowLines.join('\n')}`);
  });

  return parts.join('\n\n');
}
