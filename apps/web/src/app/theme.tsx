import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from "react";

export type Theme = "light";

/**
 * Light-only theme (prototype design). The context API is kept stable for
 * existing call sites; setTheme/toggleTheme are intentional no-ops because
 * the console ships a single light theme.
 */
const ThemeContext = createContext<{
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}>({ theme: "light", setTheme: () => undefined, toggleTheme: () => undefined });

export function ThemeProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    document.documentElement.dataset.theme = "light";
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute("content", "#f4f5f7");
  }, []);

  const setTheme = useCallback(() => undefined, []);
  const toggleTheme = useCallback(() => undefined, []);
  const value = useMemo(
    () => ({ theme: "light" as const, setTheme, toggleTheme }),
    [setTheme, toggleTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
