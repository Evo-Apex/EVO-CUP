import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import { usePreferencesStore } from "@/store/preferences";

type LocaleModule = { default: Record<string, unknown> };

const modules = import.meta.glob<LocaleModule>("../locales/*.json", { eager: true });

const resources: Record<string, { translation: Record<string, unknown> }> = {};
for (const [path, mod] of Object.entries(modules)) {
  const code = path.split("/").pop()?.replace(".json", "");
  if (code) resources[code] = { translation: mod.default };
}

const initialLanguage = usePreferencesStore.getState().language;

void i18n.use(initReactI18next).init({
  resources,
  lng: initialLanguage,
  fallbackLng: "zh-CN",
  interpolation: { escapeValue: false },
  returnNull: false,
});

usePreferencesStore.subscribe((state, prev) => {
  if (state.language !== prev.language && i18n.language !== state.language) {
    void i18n.changeLanguage(state.language);
  }
});

export default i18n;
