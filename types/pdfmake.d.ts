/** Minimal typings for the parts of pdfmake 0.3 used on the server (lib/services/reports/export.ts). */
declare module "pdfmake" {
  interface PdfMakeDocument {
    getBuffer(): Promise<Uint8Array>;
  }
  interface PdfMakeStatic {
    setFonts(fonts: Record<string, { normal: string; bold: string; italics: string; bolditalics: string }>): void;
    setUrlAccessPolicy(callback: (url: string) => boolean): void;
    localAccessPolicy?: (path: string) => boolean;
    createPdf(docDefinition: Record<string, unknown>, options?: Record<string, unknown>): PdfMakeDocument;
  }
  const pdfmake: PdfMakeStatic;
  export default pdfmake;
}
