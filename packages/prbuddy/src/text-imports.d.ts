// Bun inlines `import x from './file.md' with { type: 'text' }` as a string, also in compiled binaries.
declare module '*.md' {
  const text: string;
  export default text;
}

declare module '*.html' {
  const text: string;
  export default text;
}
