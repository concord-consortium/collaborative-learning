// Here is the type definition of the Slate document format.
// It is included here just for reference, not used by the code.
//
// type SlateNode =
//   | {
//       object: 'value';
//       document: { object: 'document'; data: any; nodes: SlateNode[] };
//     }
//   | {
//       object: 'document';
//       data: any;
//       nodes: SlateNode[];
//     }
//   | {
//       object: 'block';
//       type: string;
//       data?: any;
//       nodes: SlateNode[];
//     }
//   | {
//       object: 'text';
//       text: string;
//       marks?: { type: string }[];
//     }
//   | {
//       type: string;
//       children: SlateNode[];
//       text?: string;
//       bold?: boolean;
//       italic?: boolean;
//       underline?: boolean;
//       code?: boolean;
//       tag?: string;
//     };

interface SlateToMarkdownOptions {
  /** Renders a variable chip from its variable id. Without it a chip, which holds no text, is dropped. */
  variableChip?: (variableId: string) => string;
}

export function slateToMarkdown(slateText: any, options: SlateToMarkdownOptions = {}): string {
  let input: any;
  try {
    input = JSON.parse(slateText);
  } catch (error) {
    throw new Error("Invalid Slate document format");
  }
  const document = input.document;
  if (!document || !(document.nodes || document.children)) {
    throw new Error("Invalid Slate document format");
  }

  const lines: string[] = [];
  const children = document.nodes || document.children;

  for (const node of children) {
    lines.push(serializeNode(node, options).trim());
  }

  return lines.join('\n\n').trim();
}

function serializeNode(node: any, options: SlateToMarkdownOptions): string {
  if (node.object === 'text' && typeof node.text === 'string') {
    return applyMarks(node.text, node.marks || []);
  }

  if (node.text && typeof node.text === 'string') {
    return applyInlineFormatting(node);
  }

  if (node.type === 'm2s-variable' && options.variableChip) {
    // Older documents keep the id in `data`.
    const reference = node.reference ?? node.data?.reference;
    if (typeof reference === 'string') { return options.variableChip(reference); }
  }

  const children = (node.nodes || node.children || []).map((child: any) => serializeNode(child, options)).join('');

  switch (node.type) {
    case 'paragraph':
    case 'line':
      return children;
    case 'heading-one':
      return `# ${children}`;
    case 'heading-two':
      return `## ${children}`;
    case 'block-quote':
      return `> ${children}`;
    case 'bulleted-list':
      return (node.nodes || node.children || [])
        .map((li: any) => `- ${serializeNode(li, options)}`)
        .join('\n');
    case 'numbered-list':
      return (node.nodes || node.children || [])
        .map((li: any, i: number) => `${i + 1}. ${serializeNode(li, options)}`)
        .join('\n');
    case 'list-item':
      return children;
    case 'code-block':
      return `\`\`\`\n${children}\n\`\`\``;
    case 'link':
      return `[${children}](${node.data?.href || '#'})`;
    case 'highlight':
      return `==${children}==`;
    default:
      return children;
  }
}

function applyMarks(text: string, marks: { type: string }[]): string {
  let result = text;
  for (const mark of marks) {
    switch (mark.type) {
      case 'bold':
        result = `**${result}**`;
        break;
      case 'italic':
        result = `*${result}*`;
        break;
      case 'underline':
        result = `<u>${result}</u>`;
        break;
      case 'code':
        result = `\`${result}\``;
        break;
    }
  }
  return result;
}

function applyInlineFormatting(node: any): string {
  let text = node.text || '';
  if (node.bold) text = `**${text}**`;
  if (node.italic) text = `*${text}*`;
  if (node.underline) text = `<u>${text}</u>`;
  if (node.code) text = `\`${text}\``;
  return text;
}
