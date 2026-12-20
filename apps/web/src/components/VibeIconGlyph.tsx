import type { VibeIcon } from "@hum/domain";
import { Brain, Car, Coffee, Dumbbell, Flame, Moon, Plane } from "lucide-react";

export interface VibeIconGlyphProps {
  readonly icon: VibeIcon;
  readonly size?: number | undefined;
  readonly className?: string | undefined;
}

export function VibeIconGlyph({
  icon,
  size = 16,
  className,
}: VibeIconGlyphProps): React.JSX.Element {
  switch (icon) {
    case "car":
      return <Car size={size} className={className} aria-hidden="true" />;
    case "plane":
      return <Plane size={size} className={className} aria-hidden="true" />;
    case "brain":
      return <Brain size={size} className={className} aria-hidden="true" />;
    case "dumbbell":
      return <Dumbbell size={size} className={className} aria-hidden="true" />;
    case "moon":
      return <Moon size={size} className={className} aria-hidden="true" />;
    case "coffee":
      return <Coffee size={size} className={className} aria-hidden="true" />;
    case "flame":
      return <Flame size={size} className={className} aria-hidden="true" />;
  }
}
