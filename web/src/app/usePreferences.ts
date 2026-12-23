// The visitor's choices that outlive the page: theme, mode, view, and whether they hid the first-minute guide.
import { useCallback, useEffect, useState } from "react";
import type { Mode, View } from "../components/TopBar";
import { local, readStorage, writeStorage } from "../storage";

const THEME_KEY = "arcanum.theme";
const VIEW_KEY = "arcanum.view.v2"; // v2: the engine map became the default view
const MODE_KEY = "arcanum.mode";
const GUIDE_KEY = "arcanum.guide-hidden";

export function usePreferences() {
  const [guideOpen, setGuideOpen] = useState(() => readStorage(local, GUIDE_KEY) === null);
  const [mode, setMode] = useState<Mode>(() => (readStorage(local, MODE_KEY) === "play" ? "play" : "learn"));
  const [view, setView] = useState<View>(() => {
    const saved = readStorage(local, VIEW_KEY);
    return saved === "3d" || saved === "lab" ? saved : "2d";
  });
  const [theme, setTheme] = useState<"light" | "dark">(() => (readStorage(local, THEME_KEY) === "light" ? "light" : "dark"));

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writeStorage(local, THEME_KEY, theme);
  }, [theme]);
  useEffect(() => writeStorage(local, VIEW_KEY, view), [view]);
  useEffect(() => writeStorage(local, MODE_KEY, mode), [mode]);

  const toggleTheme = useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), []);
  // The 3D view gave up (no WebGL, or its context was lost). Its canvas also loses the context when the visitor
  // leaves 3D for another view, so fall back only while 3D is still the chosen view.
  const use2d = useCallback(() => setView((current) => (current === "3d" ? "2d" : current)), []);
  const showGuide = useCallback(() => {
    setGuideOpen(true);
    writeStorage(local, GUIDE_KEY, null);
  }, []);
  const hideGuide = useCallback(() => {
    setGuideOpen(false);
    writeStorage(local, GUIDE_KEY, "1");
  }, []);

  return { theme, toggleTheme, mode, setMode, view, setView, use2d, guideOpen, showGuide, hideGuide };
}
