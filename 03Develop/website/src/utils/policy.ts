import { createMarkdownProcessor } from '@astrojs/markdown-remark';

// Built once, shared by both languages.
const processor = createMarkdownProcessor();

interface PolicyOptions {
  analytics: boolean;
  values: Record<string, string>;
}

/**
 * Turns a privacy policy Markdown file into HTML.
 * - Keeps the `<!-- if analytics -->` part (or the `<!-- else -->` part) of each block
 * - Removes editing notes in `<!-- … -->`
 * - Fills in `{{name}}` placeholders from `values`
 */
export async function renderPolicy(markdown: string, { analytics, values }: PolicyOptions): Promise<string> {
  const text = markdown
    .replace(
      /^<!-- if analytics -->\n([\s\S]*?)(?:^<!-- else -->\n([\s\S]*?))?^<!-- end -->\n?/gm,
      (_, whenOn: string, whenOff = '') => (analytics ? whenOn : whenOff),
    )
    .replace(/<!--[\s\S]*?-->\n*/g, '')
    .replace(/\{\{(\w+)\}\}/g, (match, name: string) => values[name] ?? match);

  const leftover = text.match(/<!--|\{\{\w+\}\}/);
  if (leftover) throw new Error(`Privacy policy: unmatched marker or placeholder "${leftover[0]}"`);

  const { code } = await (await processor).render(text);
  return code;
}
