import { translator, type Language, type Translate } from "../shared/i18n";

let current: Language = "en";
export const serverLanguage = (): Language => current;
export const setServerLanguage = (language: Language): void => { current = language; };
export const t: Translate = Object.defineProperty(
  ((key: Parameters<Translate>[0], ...args: never[]) => (translator(current) as (...i: unknown[]) => string)(key, ...args)) as unknown as Translate,
  "lang", { get: () => current, enumerable: true },
);
