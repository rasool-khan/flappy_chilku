"use client";

import { useEffect } from "react";
import Game from "./components/Game";
import World from "./components/World";
import { useStoredValue } from "./lib/useStoredValue";

export default function Home() {
  const [storedXMode, setStoredXMode] = useStoredValue("flappyXMode");
  const xMode = storedXMode === "true";

  useEffect(() => {
    // The class switches every colour in globals.css
    document.documentElement.classList.toggle("x-mode", xMode);
    // Match the browser's address bar to the sky
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", xMode ? "#0A0618" : "#4EC0CA");
  }, [xMode]);

  return (
    <World>
      <Game xMode={xMode} onChangeMode={(x) => setStoredXMode(String(x))} />
    </World>
  );
}
