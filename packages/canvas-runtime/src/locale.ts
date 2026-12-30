export type CanvasLocale = 'en' | 'zh-CN';

export const canvasLocale = (lang: string): CanvasLocale =>
  lang.trim().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';

export const pageLocale = () =>
  canvasLocale(typeof document === 'undefined' ? '' : document.documentElement.lang);
