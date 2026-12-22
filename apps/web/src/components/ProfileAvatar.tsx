import { type ProfileAvatarColor, getProfileInitials } from "@hum/domain";
import { Lock } from "lucide-react";

export interface ProfileAvatarProps {
  readonly name: string;
  readonly avatarColor: ProfileAvatarColor;
  readonly size?: "xs" | "sm" | "md" | "lg" | undefined;
  readonly hasPin?: boolean | undefined;
  readonly showPinBadge?: boolean | undefined;
}

export function ProfileAvatar({
  name,
  avatarColor,
  size = "md",
  hasPin = false,
  showPinBadge = false,
}: ProfileAvatarProps): React.JSX.Element {
  const initials = getProfileInitials(name);

  return (
    <span
      className={`profile-avatar profile-avatar--${size} profile-avatar--${avatarColor}`}
      aria-hidden="true"
    >
      <span className="profile-avatar-initials">{initials}</span>
      {showPinBadge && hasPin ? (
        <span className="profile-avatar-lock" title="PIN protected">
          <Lock size={size === "lg" ? 13 : 10} />
        </span>
      ) : null}
    </span>
  );
}
