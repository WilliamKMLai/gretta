import { describe, expect, it } from 'vitest';
import { handleCommands } from './commands.mts';

describe('handleCommands', () => {
  it('unwraps inline formatting to its argument text', () => {
    expect(handleCommands('This is \\emph{important} background.')).toBe(
      'This is important background.',
    );
  });

  it('resolves nested commands by re-scanning to a fixed point', () => {
    expect(handleCommands('\\textbf{Bold \\emph{and italic}} text')).toBe('Bold and italic text');
  });

  it('extracts a section title as its own paragraph', () => {
    expect(handleCommands('Before.\n\\section{Methods}\nAfter.')).toBe(
      'Before.\n\n\nMethods\n\n\nAfter.',
    );
  });

  it('preserves citations and refs verbatim, including citep pre/post brackets', () => {
    const text = 'See \\citep[cf.][]{lindqvist2021} and \\eqref{eq:bm25}.';
    expect(handleCommands(text)).toBe(text);
  });

  it('drops includegraphics and its argument entirely', () => {
    expect(handleCommands('\\includegraphics{plot.png} caption text')).toBe(' caption text');
  });

  it('drops title/author/date, argument included', () => {
    expect(handleCommands('\\title{My Paper}\\author{A. Researcher}')).toBe('');
  });

  it('drops an unknown bareword command with no argument', () => {
    expect(handleCommands('Before \\xspace after')).toBe('Before  after');
  });

  it("keeps an unknown command's braced argument text, dropping the command", () => {
    expect(handleCommands('\\hlbox{important text}')).toBe('important text');
  });

  it('inlines footnote/thanks content into surrounding text', () => {
    expect(handleCommands('A claim.\\footnote{See appendix.}')).toBe('A claim.See appendix.');
  });

  it('replaces \\quad/\\qquad with a space rather than joining the words around them', () => {
    expect(handleCommands('budget\\qquad limit')).toBe('budget  limit');
    expect(handleCommands('a\\quad b')).toBe('a  b');
  });

  it('drops \\hspace/\\vspace, argument included', () => {
    expect(handleCommands('Before\\hspace{1em}After')).toBe('BeforeAfter');
  });
});
