export interface Instructor {
  id: string;
  name: string;
  specialty: 'ski' | 'snowboard' | 'both';
  rating: number | null;
  reviewsCount: number;
  ratingCounts?: number[];
  languages: string[];
  experienceYears: number;
  bio: string;
  bioRu?: string;
  bioEn?: string;
  avatarUrl: string;
  /** Legacy compatibility mirror only; current product pricing uses pricePerHourKZT. */
  pricePerHour: number;
  pricePerHourKZT?: number;
  isAvailable: boolean;
  /** Published contact phone, used by students to call the coach. Never the private one. */
  publicPhoneNumber?: string;
}

export interface Review {
  id: string;
  instructorId: string;
  userId: string;
  userName: string;
  userAvatar: string;
  rating: number;
  comment?: string;
  date: string;
  bookingId?: string;
}
