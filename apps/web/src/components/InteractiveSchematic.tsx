/**
 * InteractiveSchematic.tsx — app-side adapter around @netlistdraw/react.
 *
 * The canvas itself (layout, routing, editing, exports) lives in the shared
 * package. This wrapper only injects the host app's preferences (technology
 * values used for value labels) and its persistence store, so the app and
 * NetlistDraw run the same rendering code.
 */

import type { ComponentProps } from "react";
import { InteractiveAnalogSchematic as SharedInteractiveSchematic } from "@netlistdraw/react";
import { usePreferences } from "../state/preferences";
import { useInteractiveSchematic } from "../state/interactiveSchematic";

type Props = ComponentProps<typeof SharedInteractiveSchematic>;

export function InteractiveAnalogSchematic(props: Props) {
  const capDensity = usePreferences((s) => s.capDensity);
  const sheetR = usePreferences((s) => s.sheetR);
  return (
    <SharedInteractiveSchematic
      {...props}
      store={useInteractiveSchematic}
      capDensity={capDensity}
      sheetR={sheetR}
    />
  );
}
