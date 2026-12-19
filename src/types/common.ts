export interface ChatMessage {
  id: string;
  bookingId: string;
  senderId: string;
  senderName: string;
  senderAvatar: string;
  senderRole?: 'client' | 'instructor' | 'admin';
  /** Instructor profile id when message is sent from the instructor panel. */
  senderInstructorId?: string;
  /** Archived content has no verified sender attribution. */
  archived?: boolean;
  /** An archived row's stored UID matches the current viewer. */
  ownedByViewer?: boolean;
  text: string;
  timestamp: string;
  attachmentType?: 'image' | 'video' | 'link';
  attachmentUrl?: string;
  attachmentName?: string;
  attachmentSize?: number;
  /** Instructor marked this message as homework for the student cabinet. */
  isHomework?: boolean;
  /** Course/group chat: specific Participant IDs. Empty / unset = all enrolled participants. */
  homeworkForParticipantIds?: string[];
}

export enum OperationType {
  GET = 'get',
  LIST = 'list',
  WRITE = 'write',
  UPDATE = 'update',
  DELETE = 'delete',
}

export interface ErrorLog {
  id: string;
  message: string;
  stack?: string;
  timestamp: string; // ISO String
  userId?: string;
  userEmail?: string;
  url: string;
  userAgent: string;
  source: string; // 'firestore' | 'global_error' | 'unhandled_rejection' | 'custom'
  operation?: string;
  path?: string;
}

import type { BannerMediaMode } from '../lib/bannerMedia';

export interface CustomHeroSlide {
  id: string;
  line1En: string;
  line1Ru: string;
  line2En: string;
  line2Ru: string;
  line3En: string;
  line3Ru: string;
  backgroundImage: string; // e.g. 'wall', 'wall2', etc., or custom url
  /** Defaults to `image` when omitted (legacy documents). */
  backgroundMediaMode?: BannerMediaMode;
  /**
   * Horizontal focal point for this banner on mobile (0 = left edge, 50 = center, 100 = right edge).
   * Omitted values render as 50. Vertical position stays centered until a future `mobileFocalPointY`.
   */
  mobileFocalPointX?: number;
  hidden?: boolean;
}

import type { ResortOperatingHours } from '@ski-academy/shared-domain';

export interface ResortConfig {
  operatingHours?: ResortOperatingHours;
  timeZone?: string;
  /** Calendar dates (YYYY-MM-DD) in the resort's configured time zone. */
  season?: ResortSeasonSettings;
  nameEn: string;
  nameRu: string;
  subNameEn: string;
  subNameRu: string;
  latitude: number;
  longitude: number;
  showLifts?: boolean;
  openLifts?: number;
  totalLifts?: number;
  liftsStatusEn?: string;
  liftsStatusRu?: string;
  slides?: CustomHeroSlide[];
  slideIntervalSeconds?: number;
  slidesRandomOrder?: boolean;
  usdToKztRate?: number;
  /** @deprecated Display currency is always KZT; retained for reading legacy resort_data/config. */
  currency?: 'USD' | 'KZT';
}

export interface ResortSeasonPeriod {
  startDate: string;
  endDate: string;
}

export interface ResortSeasonSettings extends ResortSeasonPeriod {
  /** No high-season period when null or absent. */
  highSeason?: ResortSeasonPeriod | null;
}
