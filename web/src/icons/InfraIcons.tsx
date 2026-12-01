import React from "react";

export interface IconProps {
  size?: number;
  color?: string;
  accent?: string;
  className?: string;
}

/**
 * Bespoke multi-layer architectural engineering SVG icons for WaterChain.
 * Zero emojis anywhere in the UI; consistent across MapLibre markers and panels.
 */

export const WaterIntakeIcon: React.FC<IconProps> = ({
  size = 20,
  color = "currentColor",
  accent = "rgba(255,255,255,0.32)",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Intake headwall & arched screen bay */}
    <path d="M5 14V7.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2V14" fill={accent} stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
    {/* Trash-rack vertical intake bars */}
    <path d="M8.5 8.5v5.5M10.5 8.5v5.5M12.5 8.5v5.5" stroke={color} strokeWidth="1.25" strokeLinecap="round" />
    {/* Rising intake conduit elbow */}
    <path d="M16 9.5h3.5a1.5 1.5 0 0 1 1.5 1.5v3" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    {/* Layered river surface waves */}
    <path d="M2.5 16.5c1.8-1.2 3.5-1.2 5.2 0s3.4 1.2 5.1 0 3.4-1.2 5.1 0 2.5.8 3.6 0" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    <path d="M3.5 20c1.6-1 3.1-1 4.6 0s3.1 1 4.6 0 3.1-1 4.6 0 2.1.7 3.2 0" stroke={color} strokeWidth="1.35" strokeOpacity="0.72" strokeLinecap="round" />
  </svg>
);

export const TreatmentPlantIcon: React.FC<IconProps> = ({
  size = 20,
  color = "currentColor",
  accent = "rgba(255,255,255,0.28)",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Rapid-sand filtration hall with pitched architectural clerestory */}
    <path d="M3 16V9.2L7.5 6.5 12 9.2V16H3Z" fill={accent} stroke={color} strokeWidth="1.65" strokeLinejoin="round" />
    {/* Chemical dosing / aeration stack */}
    <path d="M6.2 7.2V4.5h2.2v1.8" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    {/* Circular clarifier sedimentation basin + rotating bridge */}
    <ellipse cx="16.8" cy="13.2" rx="4.2" ry="2.2" fill={accent} stroke={color} strokeWidth="1.6" />
    <path d="M12.6 13.2v2.8c0 1.2 1.9 2.2 4.2 2.2s4.2-1 4.2-2.2v-2.8" stroke={color} strokeWidth="1.6" />
    <path d="M16.8 11v2.2l2.6.8" stroke={color} strokeWidth="1.35" strokeLinecap="round" />
    {/* Treated effluent line */}
    <path d="M2.5 19.6c2-.9 4-.9 6 0s4 .9 6 0 4-.9 7 0" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const PipelineValveIcon: React.FC<IconProps> = ({
  size = 20,
  color = "currentColor",
  accent = "rgba(255,255,255,0.28)",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Ductile-iron pressurized main */}
    <rect x="2.5" y="13.2" width="19" height="4.6" rx="1.2" fill={accent} stroke={color} strokeWidth="1.65" />
    {/* Bolted flange collars */}
    <path d="M7.2 11.4v8.2M16.8 11.4v8.2" stroke={color} strokeWidth="2.1" strokeLinecap="round" />
    {/* Valve bonnet & rising stem */}
    <path d="M10.2 13.2V10.5h3.6v2.7M12 10.5V6.8" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    {/* Spoked gate-valve handwheel */}
    <ellipse cx="12" cy="5.5" rx="4.6" ry="1.8" stroke={color} strokeWidth="1.65" />
    <path d="M12 3.7v3.6" stroke={color} strokeWidth="1.35" />
  </svg>
);

export const WaterTowerIcon: React.FC<IconProps> = ({
  size = 20,
  color = "currentColor",
  accent = "rgba(255,255,255,0.28)",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Elevated municipal tank & conical roof */}
    <path d="M6.2 6.8L12 3.4l5.8 3.4v4.4a2.2 2.2 0 0 1-2.2 2.2H8.4a2.2 2.2 0 0 1-2.2-2.2V6.8Z" fill={accent} stroke={color} strokeWidth="1.65" strokeLinejoin="round" />
    {/* Catwalk rail & riveted band */}
    <path d="M5 9.8h14" stroke={color} strokeWidth="1.35" strokeLinecap="round" />
    {/* Central riser pipe */}
    <path d="M12 13.4v7.6" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    {/* Cross-braced steel truss legs */}
    <path d="M8.5 13.4 6.2 21M15.5 13.4 17.8 21" stroke={color} strokeWidth="1.65" strokeLinecap="round" />
    <path d="M7.6 16.8h8.8M7.1 19.6l4.9-2.8 4.9 2.8" stroke={color} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const WellheadIcon: React.FC<IconProps> = ({
  size = 20,
  color = "currentColor",
  accent = "rgba(255,255,255,0.28)",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Wellhead motor housing & discharge elbow */}
    <rect x="8.5" y="4.5" width="7" height="5" rx="1.2" fill={accent} stroke={color} strokeWidth="1.6" />
    <path d="M15.5 7H19a1.5 1.5 0 0 1 1.5 1.5v2" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
    {/* Concrete pad & casing descending into aquifer */}
    <path d="M5 12h14" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    <path d="M10.2 9.5v11M13.8 9.5v11" stroke={color} strokeWidth="1.55" />
    {/* Subsurface aquifer water table waves */}
    <path d="M3 16.5c1.5-.8 3-.8 4.5 0M16.5 16.5c1.5-.8 3-.8 4.5 0M4 19.8c1.4-.7 2.8-.7 4.2 0M15.8 19.8c1.4-.7 2.8-.7 4.2 0" stroke={color} strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);

export const FilterCartridgeIcon: React.FC<IconProps> = ({
  size = 18,
  color = "currentColor",
  accent = "rgba(15,111,184,0.14)",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Dual-stage cartridge cylinder */}
    <rect x="6" y="4" width="12" height="16" rx="2.5" fill={accent} stroke={color} strokeWidth="1.7" />
    {/* Cap collar */}
    <path d="M8.5 4V2.5h7V4M6 8h12" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
    {/* Carbon & RO membrane strata lines */}
    <path d="M8.5 11.5h7M8.5 14.5h7M8.5 17.3h4.5" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeDasharray="1.8 1.8" />
    {/* Clean drop exit */}
    <path d="M12 20v2" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

export const EvidenceSealIcon: React.FC<IconProps> = ({
  size = 18,
  color = "currentColor",
  accent = "rgba(24,125,82,0.14)",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M12 2.8l2.2 1.6 2.7-.2 1.1 2.5 2.4 1.2-.2 2.7 1.6 2.2-1.6 2.2.2 2.7-2.4 1.2-1.1 2.5-2.7-.2L12 21.2l-2.2-1.6-2.7.2-1.1-2.5-2.4-1.2.2-2.7-1.6-2.2 1.6-2.2-.2-2.7 2.4-1.2 1.1-2.5 2.7.2L12 2.8Z" fill={accent} stroke={color} strokeWidth="1.55" strokeLinejoin="round" />
    <path d="M8.6 12.2l2.3 2.3 4.6-4.8" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const OutageShutoffIcon: React.FC<IconProps> = ({
  size = 20,
  color = "currentColor",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="8.2" stroke={color} strokeWidth="1.8" />
    <path d="M6.6 6.6l10.8 10.8M17.4 6.6 6.6 17.4" stroke={color} strokeWidth="2.1" strokeLinecap="round" />
  </svg>
);

export const BackupIntertieIcon: React.FC<IconProps> = ({
  size = 20,
  color = "currentColor",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Dual-main bypass manifold */}
    <path d="M3 16h18M4.5 8h6.2l3.6 8" stroke={color} strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="14.3" cy="16" r="3" fill="#187D52" stroke={color} strokeWidth="1.6" />
    <path d="M17.8 5.5 20.5 8l-2.7 2.5" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M11 8h9" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeDasharray="2 2" />
  </svg>
);

export const HazardBoxIcon: React.FC<IconProps> = ({
  size = 16,
  color = "currentColor",
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" stroke={color} strokeWidth="1.9" strokeLinecap="round" />
    <rect x="7.5" y="7.5" width="9" height="9" stroke={color} strokeWidth="1.4" strokeDasharray="2.2 2.2" />
    <circle cx="12" cy="12" r="1.5" fill={color} />
  </svg>
);

export const MailIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <rect x="3" y="5.5" width="18" height="13" rx="2" stroke={color} strokeWidth="1.8" />
    <path d="M3.8 6.8 12 13l8.2-6.2" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const PhoneIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M5.4 4.2h3.4l1.4 4-2.1 1.7a12.5 12.5 0 0 0 5.9 5.9l1.7-2.1 4 1.4v3.4a1.8 1.8 0 0 1-2 1.8C10.1 19.8 4.2 13.9 3.7 6.2a1.8 1.8 0 0 1 1.7-2Z" stroke={color} strokeWidth="1.8" strokeLinejoin="round" />
  </svg>
);

export const DownloadReportIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M6 3.5h8.5L19 8v12.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-16a1 1 0 0 1 1-1Z" stroke={color} strokeWidth="1.75" strokeLinejoin="round" />
    <path d="M14 3.5V8h4.5M12 11v6M9.5 14.5 12 17l2.5-2.5" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ExternalLinkIcon: React.FC<IconProps> = ({ size = 13, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M14 4h6v6M20 4 11 13M18 13.5V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V7.5A1.5 1.5 0 0 1 5 6h5.5" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const HomeResidentIcon: React.FC<IconProps> = ({ size = 16, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M3.5 11.2 12 4.2l8.5 7M6 9.5V19.5h12V9.5M10 19.5v-5h4v5" stroke={color} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const PlannerBlueprintIcon: React.FC<IconProps> = ({ size = 16, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" stroke={color} strokeWidth="1.7" />
    <path d="M7.5 9.5h9M7.5 14.5h5M14.5 12.5l2.5 2-2.5 2" stroke={color} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const SearchLensIcon: React.FC<IconProps> = ({ size = 15, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <circle cx="11" cy="11" r="7" stroke={color} strokeWidth="1.9" />
    <path d="m20.5 20.5-4.2-4.2" stroke={color} strokeWidth="2" strokeLinecap="round" />
  </svg>
);

export const BrandDropIcon: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M12 2.4C12 2.4 5.2 10.3 5.2 15a6.8 6.8 0 0 0 13.6 0C18.8 10.3 12 2.4 12 2.4Z" fill="#0F6FB8" />
    <path d="M9.1 14.8c0 1.8 1.2 3.1 2.9 3.4" stroke="#E5F2FB" strokeWidth="1.7" strokeLinecap="round" />
    <circle cx="12" cy="12" r="1.4" fill="#FDFBF7" />
  </svg>
);

export const ExpandMapIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const CollapseMapIcon: React.FC<IconProps> = ({ size = 14, color = "currentColor", className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * Raw SVG string generator for imperative MapLibre HTML markers so map pins and
 * React panels share the exact same bespoke architectural iconography.
 */
export function getMarkerSvgMarkup(
  kind: "intake" | "plant" | "relay" | "tower" | "offline" | "backup" | "well"
): string {
  const stroke = "#FDFBF7";
  const accent = "rgba(255,255,255,0.28)";
  switch (kind) {
    case "intake":
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path d="M5 14V7.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2V14" fill="${accent}" stroke="${stroke}" stroke-width="1.7" stroke-linejoin="round"/>
        <path d="M8.5 8.5v5.5M10.5 8.5v5.5M12.5 8.5v5.5" stroke="${stroke}" stroke-width="1.25" stroke-linecap="round"/>
        <path d="M16 9.5h3.5a1.5 1.5 0 0 1 1.5 1.5v3" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round"/>
        <path d="M2.5 16.5c1.8-1.2 3.5-1.2 5.2 0s3.4 1.2 5.1 0 3.4-1.2 5.1 0 2.5.8 3.6 0" stroke="${stroke}" stroke-width="1.7" stroke-linecap="round"/>
      </svg>`;
    case "plant":
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path d="M3 16V9.2L7.5 6.5 12 9.2V16H3Z" fill="${accent}" stroke="${stroke}" stroke-width="1.65" stroke-linejoin="round"/>
        <path d="M6.2 7.2V4.5h2.2v1.8" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round"/>
        <ellipse cx="16.8" cy="13.2" rx="4.2" ry="2.2" fill="${accent}" stroke="${stroke}" stroke-width="1.6"/>
        <path d="M12.6 13.2v2.8c0 1.2 1.9 2.2 4.2 2.2s4.2-1 4.2-2.2v-2.8" stroke="${stroke}" stroke-width="1.6"/>
        <path d="M2.5 19.6c2-.9 4-.9 6 0s4 .9 6 0 4-.9 7 0" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round"/>
      </svg>`;
    case "relay":
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <rect x="2.5" y="13.2" width="19" height="4.6" rx="1.2" fill="${accent}" stroke="${stroke}" stroke-width="1.65"/>
        <path d="M7.2 11.4v8.2M16.8 11.4v8.2" stroke="${stroke}" stroke-width="2.1" stroke-linecap="round"/>
        <path d="M10.2 13.2V10.5h3.6v2.7M12 10.5V6.8" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round"/>
        <ellipse cx="12" cy="5.5" rx="4.6" ry="1.8" stroke="${stroke}" stroke-width="1.65"/>
      </svg>`;
    case "offline":
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="8.2" stroke="${stroke}" stroke-width="1.8"/>
        <path d="M6.6 6.6l10.8 10.8M17.4 6.6 6.6 17.4" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round"/>
      </svg>`;
    case "backup":
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path d="M3 16h18M4.5 8h6.2l3.6 8" stroke="${stroke}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="14.3" cy="16" r="3" fill="#187D52" stroke="${stroke}" stroke-width="1.6"/>
        <path d="M17.8 5.5 20.5 8l-2.7 2.5" stroke="${stroke}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case "well":
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <rect x="8.5" y="4.5" width="7" height="5" rx="1.2" fill="${accent}" stroke="${stroke}" stroke-width="1.6"/>
        <path d="M5 12h14M10.2 9.5v11M13.8 9.5v11" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round"/>
      </svg>`;
    case "tower":
    default:
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path d="M6.2 6.8L12 3.4l5.8 3.4v4.4a2.2 2.2 0 0 1-2.2 2.2H8.4a2.2 2.2 0 0 1-2.2-2.2V6.8Z" fill="${accent}" stroke="${stroke}" stroke-width="1.65" stroke-linejoin="round"/>
        <path d="M5 9.8h14M12 13.4v7.6M8.5 13.4 6.2 21M15.5 13.4 17.8 21M7.6 16.8h8.8" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round"/>
      </svg>`;
  }
}
