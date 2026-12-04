"use client";

import { useEffect } from "react";

import { adoptBrowserTimezoneAction } from "@/server/settings";

/**
 * Rendered only while no timezone has been chosen: tells the server which
 * zone this browser is in, once, so that a new account's "today" is its
 * owner's day and not the server's.
 */
export function TimezoneAdopter() {
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone) void adoptBrowserTimezoneAction(zone);
  }, []);
  return null;
}
