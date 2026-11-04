import { createMemoryRouter, RouterProvider } from "react-router-dom";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import type { Preview } from "@storybook/react-vite";
import { ThemeProvider } from "../src/design-system";
import "../src/design-system/tokens.css";
const preview: Preview = {
  globalTypes: {
    theme: {
      description: "Theme",
      toolbar: { icon: "circlehollow", items: ["light", "dark"] },
    },
    brand: {
      description: "Organization seed",
      toolbar: {
        icon: "paintbrush",
        items: ["#12467F", "#FFFFFF", "#006B54", "#FDBA74"],
      },
    },
  },
  initialGlobals: { theme: "light", brand: "#12467F" },
  decorators: [
    (Story, context) => {
      const router = createMemoryRouter([{ path: "*", element: <Story /> }]);
      return (
        <div className="story-surface" data-theme={context.globals.theme}>
          <ThemeProvider brandSeed={context.globals.brand}>
            <RouterProvider router={router} />
          </ThemeProvider>
        </div>
      );
    },
  ],
  parameters: { a11y: { test: "error" }, layout: "fullscreen" },
};
export default preview;
