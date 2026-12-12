"use client";

import type { Provider } from "@/components/Assistant";
import { Dropdown, type Option } from "@/components/Dropdown";
import { decode, encode, isSmall, MAX_FAVORITES, type ModelChoice } from "@/lib/llm/models";
import { createClient, updateMeta } from "@/utils/supabase/client";

/** Saves the starred models (user_metadata.ai_favorites), as encode() strings. */
export const saveFavorites = (f: string[]) => updateMeta(createClient(), { data: { ai_favorites: f.slice(0, MAX_FAVORITES) } });

const FAV = "fav|"; // favourite rows repeat a model from a provider's list, so their values need their own prefix
const pid = (p: Provider) => p.id as ModelChoice["provider"];

/**
 * Two pickers: the AI app (provider), then one of its models. A star on each model row adds it to Favourites,
 * which sit at the top of the model list, from any app that is ready. Picking an app that isn't set up still
 * picks it, so the caller can show its setup.
 */
export function ModelPicker({ providers, choice, favorites, onPick, onFavorites, field = false }: {
  providers: Provider[];
  choice: ModelChoice | null;
  favorites: string[];
  onPick: (c: ModelChoice) => void;
  onFavorites: (f: string[]) => void;
  /** Full-width form fields (Settings) instead of small pills (the chat header). */
  field?: boolean;
}) {
  const list: Provider[] = providers.length ? providers : [{ id: "openrouter", label: "OpenRouter", model: null, ready: true }];
  const current = list.find((p) => p.id === choice?.provider) ?? list[0];
  const starred = new Set(favorites);
  const star = (v: string) => ({
    on: starred.has(v),
    toggle: () => onFavorites(starred.has(v) ? favorites.filter((f) => f !== v) : [...favorites, v].slice(-MAX_FAVORITES)),
  });

  // A ready app's rows: its default (not for a local server, which has no default), then each model it can run.
  const rows = (p: Provider): Option[] =>
    !p.ready ? [] : [
      ...(p.id === "local" ? [] : [{ value: encode({ provider: pid(p), model: null }), label: "Default", hint: p.model ?? undefined }]),
      ...(p.models ?? []).map((m) => ({ value: encode({ provider: pid(p), model: m.id }), label: m.label, hint: isSmall(p.id, m.id) ? "Smaller, faster" : undefined })),
    ];

  // Favourites that can still run, in the order they were starred. A model a provider no longer lists drops out.
  const everyRow = new Map(list.flatMap((p) => rows(p).map((o) => [o.value, { o, p }] as const)));
  const favRows: Option[] = favorites.flatMap((v) => {
    const hit = everyRow.get(v);
    return hit ? [{ value: FAV + v, label: hit.o.label === "Default" ? `${hit.p.label} default` : hit.o.label, hint: hit.p.label, group: "Favourites", star: star(v) }] : [];
  });
  const mine = rows(current).map((o) => ({ ...o, group: favRows.length ? current.label : undefined, star: star(o.value) }));
  const models = [...favRows, ...mine];

  // The model list shows the saved model, or the app's default when the saved one isn't listed any more.
  const saved = choice && choice.provider === current.id ? encode(choice) : "";
  const value = mine.some((o) => o.value === saved) ? saved : mine[0]?.value ?? "";

  const apps: Option[] = list.map((p) => ({
    value: p.id,
    label: p.label,
    hint: p.ready ? undefined : p.found ? `${p.found}. Pick it to set it up.` : "Not set up yet. Pick it to set it up.",
  }));
  const pickApp = (id: string) => {
    if (id === current.id) return;
    const p = list.find((x) => x.id === id);
    // A local server has no default, so it starts on its first model.
    onPick({ provider: id as ModelChoice["provider"], model: p?.id === "local" ? p.models?.[0]?.id ?? null : null });
  };
  const pickModel = (v: string) => onPick(decode(v.startsWith(FAV) ? v.slice(FAV.length) : v));

  const variant = field ? "field" : "pill";
  return (
    <div className={field ? "grid gap-2 sm:grid-cols-2" : "flex min-w-0 items-center gap-1"}>
      <div className={field ? "" : "min-w-0 shrink-0 max-w-[45%] flex"}>
        <Dropdown label="AI app" value={current.id} onChange={pickApp} options={apps} variant={variant} placeholder={field ? "AI app" : undefined} calm />
      </div>
      {models.length > 0 && (
        <div className={field ? "" : "min-w-0 flex-1 flex"}>
          <Dropdown label="Model" value={value} onChange={pickModel} options={models} variant={variant} placeholder={value ? undefined : "Favourites"} searchable={models.length > 8} calm />
        </div>
      )}
    </div>
  );
}
