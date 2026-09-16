/**
 * Minimal ambient type declaration for `html2pdf.js`. The package has no
 * bundled @types and we only call the fluent builder, so a permissive
 * `any` shape is enough for our usage in lib/exporters/pdf.ts.
 */
declare module 'html2pdf.js' {
  // The package exports a callable that returns a builder. Anything goes
  // beyond that — keep the surface narrow but unblocking.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const html2pdf: any;
  export default html2pdf;
}
