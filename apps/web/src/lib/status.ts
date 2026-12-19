import type {
  DeploymentState,
  PlatformRole,
  ProjectLifecycleState,
  ProjectVisibility,
  ReleaseStatus,
  UserStatus,
} from "@staticcloud/shared";
import type { BadgeProps } from "../components/ui/badge.js";

export type BadgeTone = NonNullable<BadgeProps["tone"]>;

export const PROJECT_LIFECYCLE_META: Record<
  ProjectLifecycleState,
  { label: string; tone: BadgeTone; description: string }
> = {
  draft: { label: "Draft", tone: "neutral", description: "No release published yet" },
  active: { label: "Live", tone: "success", description: "Serving the active release" },
  disabled: {
    label: "Disabled",
    tone: "warning",
    description: "Hosting paused, data retained",
  },
  archived: {
    label: "Archived",
    tone: "neutral",
    description: "Archived — read-only history",
  },
  deleting: { label: "Deleting", tone: "danger", description: "Deletion in progress" },
  deleted: { label: "Deleted", tone: "danger", description: "Deleted" },
  recovery_required: {
    label: "Recovery required",
    tone: "danger",
    description: "Needs operator attention",
  },
  suspended: {
    label: "Suspended",
    tone: "warning",
    description: "Suspended by a platform admin",
  },
};

export const DEPLOYMENT_STATE_META: Record<
  DeploymentState,
  { label: string; tone: BadgeTone }
> = {
  created: { label: "Created", tone: "neutral" },
  uploading: { label: "Uploading", tone: "info" },
  uploaded: { label: "Uploaded", tone: "info" },
  queued: { label: "Queued", tone: "info" },
  validating: { label: "Validating", tone: "info" },
  extracting: { label: "Extracting", tone: "info" },
  verifying: { label: "Verifying", tone: "info" },
  preparing: { label: "Preparing release", tone: "info" },
  ready: { label: "Ready to publish", tone: "accent" },
  publishing: { label: "Publishing", tone: "info" },
  published: { label: "Published", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  interrupted: { label: "Interrupted", tone: "warning" },
  rolled_back: { label: "Rolled back", tone: "warning" },
  superseded: { label: "Superseded", tone: "neutral" },
};

/** Ordered pipeline stages shown on the deployment timeline. */
export const DEPLOYMENT_STAGES: Array<{
  key: string;
  label: string;
  states: DeploymentState[];
}> = [
  {
    key: "queued",
    label: "Queued",
    states: ["created", "uploading", "uploaded", "queued"],
  },
  { key: "validating", label: "Validating", states: ["validating"] },
  { key: "extracting", label: "Extracting", states: ["extracting"] },
  {
    key: "verifying",
    label: "Verifying & preparing",
    states: ["verifying", "preparing"],
  },
  { key: "publishing", label: "Publishing", states: ["ready", "publishing"] },
  { key: "published", label: "Published", states: ["published"] },
];

export const RELEASE_STATUS_META: Record<
  ReleaseStatus,
  { label: string; tone: BadgeTone }
> = {
  staging: { label: "Staging", tone: "info" },
  ready: { label: "Ready", tone: "accent" },
  published: { label: "Published", tone: "success" },
  superseded: { label: "Superseded", tone: "neutral" },
  archived: { label: "Archived", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
  deleted: { label: "Deleted", tone: "danger" },
};

export const USER_STATUS_META: Record<UserStatus, { label: string; tone: BadgeTone }> = {
  active: { label: "Active", tone: "success" },
  invited: { label: "Invited", tone: "info" },
  password_change_required: { label: "Must change password", tone: "warning" },
  locked: { label: "Locked", tone: "danger" },
  disabled: { label: "Disabled", tone: "neutral" },
};

export const PLATFORM_ROLE_META: Record<
  PlatformRole,
  { label: string; tone: BadgeTone }
> = {
  super_admin: { label: "Super Admin", tone: "accent" },
  admin: { label: "Admin", tone: "info" },
  user: { label: "User", tone: "neutral" },
};

export const VISIBILITY_META: Record<
  ProjectVisibility,
  { label: string; tone: BadgeTone; description: string }
> = {
  public: {
    label: "Public",
    tone: "success",
    description: "Anyone on the internet can visit this site.",
  },
  authenticated: {
    label: "Authenticated",
    tone: "info",
    description: "Visitors must sign in to StaticCloud first.",
  },
  restricted: {
    label: "Restricted",
    tone: "warning",
    description: "Only project members and platform admins can visit.",
  },
};
