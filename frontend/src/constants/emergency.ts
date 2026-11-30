import type { TripStatus } from "../types/api";

/** Patient-facing words for each ambulance step (English i18n keys). */
export const TRIP_LABEL: Record<TripStatus | "REQUESTED", string> = {
  REQUESTED: "Request received — finding an ambulance",
  DISPATCHED: "Ambulance assigned",
  ON_THE_WAY: "Ambulance on the way",
  ARRIVED_AT_PICKUP: "Ambulance has arrived",
  TRANSPORTING: "On the way to the hospital",
  AT_HOSPITAL: "Reached the hospital",
};

/** Desk button for moving to that step. */
export const TRIP_ACTION: Record<TripStatus, string> = {
  DISPATCHED: "Dispatched",
  ON_THE_WAY: "On the way",
  ARRIVED_AT_PICKUP: "Arrived at pickup",
  TRANSPORTING: "Patient on board",
  AT_HOSPITAL: "At hospital",
};

export const ETA_CHOICES = [5, 10, 15, 20];
