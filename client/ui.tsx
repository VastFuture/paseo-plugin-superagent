import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Platform, Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { STATUS_DOT, TYPE, isDarkColor, mix, readableOn, withAlpha } from "../shared/design";
import { markdownPreview, type Tone } from "../shared/labels";
import { startWebPulse, startWebRotation, subscribeWebReducedMotion } from "./web";
import { useT } from "./i18n";

export type Theme = PluginHostProps["theme"];
export { TYPE, withAlpha } from "../shared/design";
export const fontSize = { sm: 12, base: 14, stat: 20 } as const;
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = { chip: 4, md: 6, block: 6, lg: 8, card: 8, overlay: 12, bubble: 16, bubbleTail: 2, full: 999 } as const;

const WEB = Platform?.OS === "web";
export const HAIRLINE = WEB ? 1 : 0.5;
export const TOUCH = Platform?.OS !== undefined && !WEB;
export const ROW = { height: { desktop: 26, touch: 28 }, hit: 44, bleed: 8, paddingX: 8, gap: 8, iconSlot: 16, iconSlotPad: 2, icon: 14, textColumn: 24, stackGap: 4 } as const;
export const WEB_TRANSITION: ViewStyle = WEB
  ? ({ transitionProperty: "background-color, border-color, box-shadow, color, opacity", transitionDuration: "120ms", transitionTimingFunction: "ease-out" } as ViewStyle) : {};

function shadow(isDark: boolean, hover: boolean): ViewStyle {
  const [y, blur, light, dark] = hover ? [2, 6, 0.14, 0.38] : [1, 2, 0.06, 0.18];
  const opacity = isDark ? dark : light;
  return WEB ? ({ boxShadow: `0px ${y}px ${blur}px rgba(0, 0, 0, ${opacity})` } as ViewStyle)
    : { shadowColor: "#000", shadowOffset: { width: 0, height: y }, shadowOpacity: opacity, shadowRadius: blur / 2, elevation: hover ? 2 : 1 };
}

let cachedKey = "";
let cachedTokens: ReturnType<typeof buildTokens> | null = null;

function buildTokens(c: Theme["colors"]) {
  const isDark = isDarkColor(c.surface0);
  const bg = isDark ? c.surface2 : c.surface0;
  const status = isDark ? STATUS_DOT.dark : STATUS_DOT.light;
  const warn = c.statusWarning || status.warning, danger = c.statusDanger || status.danger;
  return {
    isDark, status,
    hover: mix(c.surface0, c.foreground, isDark ? 0.03 : 0.025),
    pressed: mix(c.surface0, c.foreground, isDark ? 0.06 : 0.045),
    row: {
      target: c.foregroundMuted, targetActive: mix(c.foregroundMuted, c.foreground, 0.5),
      meta: mix(c.foregroundMuted, c.surface0, 0.1), icon: mix(c.foregroundMuted, c.surface0, 0.3),
      body: mix(c.surface1, c.surface0, 0.3), bodyText: mix(c.foreground, c.foregroundMuted, 0.25),
    },
    card: {
      background: bg, border: c.border,
      pillFill: mix(bg, c.foreground, isDark ? 0.06 : 0.035),
      pillBorder: mix(c.border, c.foreground, isDark ? 0.08 : 0.05),
      buttonBorder: mix(c.border, c.foreground, isDark ? 0.2 : 0.05),
      controlHover: mix(bg, c.foreground, isDark ? 0.1 : 0.07),
      current: mix(bg, c.accent, isDark ? 0.1 : 0.07), currentBorder: mix(c.border, c.accent, 0.45),
      failed: mix(bg, danger, isDark ? 0.08 : 0.05), failedBorder: mix(c.border, danger, isDark ? 0.4 : 0.35),
      attention: mix(bg, warn, isDark ? 0.08 : 0.06), attentionBorder: mix(c.border, warn, isDark ? 0.45 : 0.4),
      shadow: shadow(isDark, false), shadowHover: shadow(isDark, true),
    },
  };
}

export function chatTokens(theme: Theme) {
  const c = theme.colors;
  const key = [c.surface0, c.surface1, c.surface2, c.border, c.foreground, c.foregroundMuted, c.accent, c.statusWarning, c.statusDanger].join("|");
  if (cachedTokens && key === cachedKey) return cachedTokens;
  cachedKey = key;
  return (cachedTokens = buildTokens(c));
}

export function hueTokens(theme: Theme, hue: string, surface: string) {
  const wash = mix(surface, hue, chatTokens(theme).isDark ? 0.16 : 0.1);
  return { text: readableOn(hue, [surface, wash], theme.colors.foreground), wash, border: mix(surface, hue, chatTokens(theme).isDark ? 0.45 : 0.4) };
}

export const agentStatusColors = (theme: Theme) => chatTokens(theme).status;
export const statusMarkSize = (box: number) => (box < 16 ? box * 0.75 : 12 + (box - 16) / 2);

export function toneColor(tone: Tone, theme: Theme): string {
  const c = theme.colors;
  return tone === "success" ? c.statusSuccess : tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : tone === "muted" ? c.foregroundMuted : c.foreground;
}

export function toneDotColor(tone: Tone, theme: Theme): string {
  const s = chatTokens(theme).status;
  return tone === "success" ? s.success : tone === "warning" ? s.warning : tone === "danger" ? s.danger
    : tone === "muted" ? mix(theme.colors.foregroundMuted, theme.colors.surface0, 0.3) : theme.colors.foregroundMuted;
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return subscribeWebReducedMotion(setReduced);
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (active) setReduced(v); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => { active = false; sub.remove(); };
  }, []);
  return reduced;
}

export function RunningStatusRing({ color, size = 16 }: { color: string; size?: number }) {
  const arc = useRef<unknown>(null);
  const reduced = useReducedMotion();
  useEffect(() => (reduced ? undefined : startWebRotation(arc.current)), [reduced]);
  const mark = statusMarkSize(size), scale = mark / 12, dot = 6 * scale, offset = (size - mark) / 2;
  const circle: ViewStyle = { position: "absolute", left: offset, top: offset, width: mark, height: mark, borderRadius: mark / 2, borderWidth: 1.5 * scale };
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
      <View style={{ ...circle, borderColor: color, opacity: 0.3 }} />
      <View ref={(n) => { arc.current = n; }} style={{ ...circle, borderColor: "transparent", borderTopColor: color, opacity: 0.9 }} />
      <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color }} />
    </View>
  );
}

export function RunningDot({ color, size = 6, accessibilityLabel }: { color: string; size?: number; accessibilityLabel?: string }) {
  const t = useT();
  const node = useRef<unknown>(null);
  const reduced = useReducedMotion();
  useEffect(() => (reduced ? undefined : startWebPulse(node.current)), [reduced]);
  return <View ref={(n) => { node.current = n; }} accessibilityRole="progressbar" accessibilityLabel={accessibilityLabel ?? t("sidebar.inProgress")}
    style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, flexShrink: 0 }} />;
}

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost";
export type CardState = "rest" | "current" | "failed" | "attention";

export function Button({
  theme, label, icon, onPress, variant = "secondary", size = "sm", danger = false, emphasized = false, disabled = false, accessibilityLabel,
}: {
  theme: Theme; label?: string; icon?: string; onPress(): void; variant?: ButtonVariant;
  size?: "xs" | "sm"; danger?: boolean; emphasized?: boolean; disabled?: boolean; accessibilityLabel?: string;
}) {
  const [hovered, setHovered] = useState(false);
  const c = theme.colors, tokens = chatTokens(theme);
  const height = size === "xs" ? 28 : 32, filled = variant === "primary", bordered = variant === "outline" || variant === "secondary";
  const dangerHue = danger ? hueTokens(theme, c.statusDanger, c.surface0) : null;
  const type = size === "xs" ? { size: 12, lineHeight: 16 } : TYPE.button;
  const textColor = filled ? (danger ? c.surface0 : c.accentForeground)
    : dangerHue?.text ?? (variant === "ghost" && !hovered ? c.foregroundMuted : c.foreground);
  const iconColor = filled ? textColor : dangerHue?.text ?? (variant === "ghost" && hovered ? c.foreground : c.foregroundMuted);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled }} disabled={disabled}
      onPress={onPress} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)} hitSlop={4}
      style={({ pressed }) => {
        const active = (pressed || hovered) && !disabled;
        const backgroundColor = filled ? (danger ? c.statusDanger : c.accent)
          : emphasized && dangerHue ? dangerHue.wash
          : variant === "secondary" ? (pressed ? tokens.pressed : tokens.hover)
          : variant === "ghost" && active ? (pressed ? tokens.pressed : tokens.hover)
          : variant === "outline" && pressed ? tokens.hover : "transparent";
        return {
          height, minWidth: height, paddingHorizontal: label ? (size === "xs" ? 10 : 12) : 0,
          flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: radius.block,
          borderWidth: bordered || (danger && !filled && variant !== "ghost") ? HAIRLINE : 0,
          borderColor: dangerHue?.border ?? tokens.card.buttonBorder, backgroundColor,
          opacity: disabled ? 0.5 : filled && active ? 0.88 : 1, ...WEB_TRANSITION,
          ...(bordered && hovered && !disabled ? tokens.card.shadowHover : null),
        };
      }}>
      {icon ? <Icon name={icon} size={14} color={iconColor} /> : null}
      {label ? <Text numberOfLines={1} style={{ color: textColor, fontSize: type.size, lineHeight: type.lineHeight, fontWeight: "500" }}>{label}</Text> : null}
    </Pressable>
  );
}

export function ConfirmButton({ theme, label, confirmLabel, icon, onConfirm, size = "sm", variant = "outline", disabled, accessibilityLabel, onArmedChange }: {
  theme: Theme; label?: string; confirmLabel: string; icon?: string; onConfirm(): void;
  size?: "xs" | "sm"; variant?: ButtonVariant; disabled?: boolean; accessibilityLabel?: string; onArmedChange?(armed: boolean): void;
}) {
  const [armed, setArmed] = useState(false);
  const arm = (v: boolean) => { setArmed(v); onArmedChange?.(v); };
  useEffect(() => { if (!armed) return; const timer = setTimeout(() => arm(false), 4000); return () => clearTimeout(timer); }, [armed]);
  return armed
    ? <Button theme={theme} variant="outline" danger emphasized size={size} icon="CircleAlert" label={confirmLabel} disabled={disabled} onPress={() => { arm(false); onConfirm(); }} />
    : <Button theme={theme} variant={variant} size={size} icon={icon} label={label} disabled={disabled} accessibilityLabel={accessibilityLabel} onPress={() => arm(true)} />;
}

export function cardSurface(theme: Theme, state: CardState = "rest"): ViewStyle {
  const card = chatTokens(theme).card;
  const fill = state === "current" ? card.current : state === "failed" ? card.failed : state === "attention" ? card.attention : card.background;
  const border = state === "current" ? card.currentBorder : state === "failed" ? card.failedBorder : state === "attention" ? card.attentionBorder : card.border;
  return { backgroundColor: fill, borderWidth: HAIRLINE, borderColor: border, borderRadius: radius.card, ...card.shadow };
}

export const Card = ({ theme, children, style, state = "rest" }: { theme: Theme; children: ReactNode; style?: StyleProp<ViewStyle>; state?: CardState }) =>
  <View style={[cardSurface(theme, state), { overflow: "hidden" }, style]}>{children}</View>;

export function StatusBadge({ theme, label, tone, dot = true }: { theme: Theme; label: string; tone: Tone; dot?: boolean }) {
  const tokens = chatTokens(theme);
  const hue = tone === "success" || tone === "warning" || tone === "danger" ? toneColor(tone, theme) : null;
  const fill = hue ? mix(tokens.card.background, hue, tokens.isDark ? 0.16 : 0.1) : tokens.card.pillFill;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, height: 20, paddingHorizontal: 7, borderRadius: radius.full,
      borderWidth: HAIRLINE, borderColor: hue ? mix(tokens.card.background, hue, tokens.isDark ? 0.34 : 0.26) : tokens.card.pillBorder,
      backgroundColor: fill, flexShrink: 1, minWidth: 0 }}>
      {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: toneDotColor(tone, theme) }} /> : null}
      <Text numberOfLines={1} style={{ flexShrink: 1, color: hue ? hueTokens(theme, hue, fill).text : theme.colors.foregroundMuted,
        fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>{label}</Text>
    </View>
  );
}

export function Notice({ theme, tone, title, description, children }: { theme: Theme; tone: "warning" | "danger" | "default"; title: string; description?: string | null; children?: ReactNode }) {
  const tokens = chatTokens(theme);
  const hue = tone === "default" ? null : toneColor(tone, theme);
  const fill = hue ? mix(theme.colors.surface0, hue, tokens.isDark ? 0.08 : 0.06) : tokens.card.background;
  const color = hue ? hueTokens(theme, hue, fill).text : theme.colors.foreground;
  return (
    <View accessibilityRole="alert" style={{ flexDirection: "row", gap: 10, paddingVertical: space.md, paddingHorizontal: 14, borderWidth: HAIRLINE,
      borderRadius: radius.card, borderColor: hue ? mix(theme.colors.border, hue, 0.35) : theme.colors.border, backgroundColor: fill }}>
      <View style={{ height: TYPE.body.lineHeight, justifyContent: "center" }}>
        <Icon name={tone === "danger" ? "CircleAlert" : tone === "warning" ? "TriangleAlert" : "Info"} size={16} color={color} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color, fontSize: TYPE.body.size, lineHeight: TYPE.body.lineHeight, fontWeight: "600" }}>{title}</Text>
        {description ? <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: TYPE.labelRead.size, lineHeight: TYPE.labelRead.lineHeight }}>{description}</Text> : null}
        {children ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginTop: space.sm }}>{children}</View> : null}
      </View>
    </View>
  );
}

export const StatTile = ({ theme, label, value, tone = "default", caption }: { theme: Theme; label: string; value: number; tone?: Tone; caption?: string | null }) => (
  <Card theme={theme} style={{ flex: 1, minWidth: 0, paddingVertical: 10, paddingHorizontal: space.md, gap: 2 }}>
    <Text style={{ color: tone === "default" ? theme.colors.foreground : toneColor(tone, theme), fontSize: TYPE.stat.size, lineHeight: TYPE.stat.lineHeight, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{value}</Text>
    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight }}>
      {label}{caption ? <Text style={{ color: theme.colors.statusWarning }}>{` · ${caption}`}</Text> : null}
    </Text>
  </Card>
);

export const GroupLabel = ({ theme, children, trailing }: { theme: Theme; children: string; trailing?: ReactNode }) => (
  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm, minHeight: 20 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: TYPE.caption.size, lineHeight: TYPE.caption.lineHeight, fontWeight: "600" }}>{children}</Text>
    {trailing}
  </View>
);

export function TextButton({ theme, label, onPress, accessibilityLabel }: { theme: Theme; label: string; onPress(): void; accessibilityLabel?: string }) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} hitSlop={6} onPress={onPress}
      onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)} style={{ alignSelf: "flex-start" }}>
      <Text style={{ color: hovered ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: TYPE.button.size, lineHeight: TYPE.button.lineHeight, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

export function CopyButton({ theme, text, label, touch = false }: { theme: Theme; text: string; label?: string; touch?: boolean }) {
  const t = useT();
  const toast = useToast();
  const tokens = chatTokens(theme);
  const [copied, setCopied] = useState(false);
  const [hovered, setHovered] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1200); return () => clearTimeout(timer); }, [copied]);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={copied ? t("chat.copied") : label ?? t("chat.copy")} hitSlop={touch ? 10 : 4}
      onPress={() => void copyText(text).then(() => { setCopied(true); toast.show(t("chat.copied"), { variant: "success" }); },
        (e: unknown) => toast.error(t("chat.copyFailed", { error: e instanceof Error ? e.message : String(e) })))}
      onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({ width: 24, height: 24, alignItems: "center", justifyContent: "center", borderRadius: radius.chip,
        backgroundColor: pressed ? tokens.pressed : hovered ? tokens.hover : "transparent", ...WEB_TRANSITION })}>
      <Icon name={copied ? "Check" : "Copy"} size={14} color={copied ? tokens.status.success : hovered ? theme.colors.foreground : theme.colors.foregroundMuted} />
    </Pressable>
  );
}

export function ExpandableText({ theme, text, lines = 3, color, markdown = false }: { theme: Theme; text: string; lines?: number; color?: string; markdown?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trimmed = text.trim();
  const long = trimmed.length > lines * 64 || trimmed.split("\n").length > lines;
  const toggle = long ? <View style={{ marginTop: space.xs }}><TextButton theme={theme} label={open ? t("chat.collapse") : t("chat.expandAll")} onPress={() => setOpen((v) => !v)} /></View> : null;
  if (open && markdown) return <View><Markdown>{trimmed}</Markdown>{toggle}</View>;
  return (
    <View>
      <Text selectable numberOfLines={open ? undefined : lines} style={{ color: color ?? theme.colors.foreground, fontSize: TYPE.labelRead.size, lineHeight: TYPE.labelRead.lineHeight }}>
        {markdown ? markdownPreview(trimmed) : trimmed}
      </Text>
      {toggle}
    </View>
  );
}
