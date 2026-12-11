import { en } from "./locales/en";
import { zhCN } from "./locales/zh-CN";

export type Language = "en" | "zh-CN";
export const LANGUAGES: readonly Language[] = ["en", "zh-CN"];
export type MessageTree = { readonly [key: string]: string | MessageTree };

type PluralSuffix = "zero" | "one" | "two" | "few" | "many" | "other";
type MinorPlural = Exclude<PluralSuffix, "other">;

export type Translation<T> = {
  readonly [K in keyof T as K extends `${string}_${MinorPlural}` ? never : K]: T[K] extends string ? string : Translation<T[K]>;
} & {
  readonly [K in keyof T as K extends `${string}_${MinorPlural}` ? K : never]?: string;
};

type Join<P extends string, K extends string> = P extends "" ? K : `${P}.${K}`;
type BaseKey<K extends string> = K extends `${infer Base}_${PluralSuffix}` ? Base : K;
type KeysOf<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? Join<P, BaseKey<K>> : KeysOf<T[K], Join<P, K>>;
}[keyof T & string];

export type MessageKey = KeysOf<typeof en>;

type Lookup<T, K extends string> = K extends `${infer Head}.${infer Rest}`
  ? Head extends keyof T ? Lookup<T[Head], Rest> : never
  : K extends keyof T ? T[K] : never;
type Placeholders<V> = V extends `${string}{{${infer Name}}}${infer Rest}` ? Name | Placeholders<Rest> : never;
type Source<K extends string> = Lookup<typeof en, K> | Lookup<typeof en, `${K}_one`> | Lookup<typeof en, `${K}_other`>;
export type MessageVars<K extends MessageKey> = Placeholders<Source<K>>;
export type MessageValue = string | number;
type Args<K extends MessageKey> = [MessageVars<K>] extends [never] ? [] : [vars: { readonly [N in MessageVars<K>]: MessageValue }];

export interface Translate {
  <K extends MessageKey>(key: K, ...args: Args<K>): string;
  readonly lang: Language;
}

const RESOURCES: Readonly<Record<Language, MessageTree>> = { en, "zh-CN": zhCN };
const PLACEHOLDER = /{{\s*-?\s*([^},\s]+)[^}]*}}/g;

export function resolveLanguage(locale: string | null | undefined): Language {
  const tag = (locale ?? "").trim().toLowerCase().replace(/_/g, "-");
  return tag === "zh" || tag === "zh-cn" || tag === "zh-hans" || tag.startsWith("zh-hans-") ? "zh-CN" : "en";
}

function lookup(tree: MessageTree, path: string): string | undefined {
  let node: string | MessageTree | undefined = tree;
  for (const part of path.split(".")) {
    if (!node || typeof node === "string") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

export function translate(lang: Language, key: string, vars?: Readonly<Record<string, MessageValue>>): string {
  const count = vars?.count;
  for (const language of lang === "en" ? (["en"] as const) : ([lang, "en"] as const)) {
    const tree = RESOURCES[language];
    const form = language === "en" && count === 1 ? "one" : "other";
    const template = (typeof count === "number" ? lookup(tree, `${key}_${form}`) ?? lookup(tree, `${key}_other`) : undefined) ?? lookup(tree, key);
    if (template !== undefined) {
      return vars ? template.replace(PLACEHOLDER, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : template;
    }
  }
  return key;
}

export const allTranslations = (key: MessageKey): string[] => [...new Set(LANGUAGES.map((l) => translate(l, key)))];

const translators = new Map<Language, Translate>();
export function translator(lang: Language): Translate {
  let t = translators.get(lang);
  if (!t) {
    t = Object.assign((key: string, vars?: Readonly<Record<string, MessageValue>>) => translate(lang, key, vars), { lang }) as unknown as Translate;
    translators.set(lang, t);
  }
  return t;
}
