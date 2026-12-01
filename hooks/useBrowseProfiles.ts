import { useCallback, useMemo, useState, useEffect, useRef } from 'react'
import { useAuth } from '@/context/auth-context'
import { supabase } from '@/lib/supabase'
import { useProfile } from './useProfile'
import type { ProfileData } from './useProfile'
import { useSubscription } from '@/hooks/useSubscription'
import { calculateCompatibilityPercentage, isOrientationCompatible } from '@/utils/matching'

const FREE_DAILY_PROFILE_LIMIT = 10
const PROFILE_FETCH_TIMEOUT_MS = 15000
const PROFILE_PAGE_SIZE = 24

export type BrowseProfileData = ProfileData & { compatibility: number }

const BROWSE_FIELDS = [
  'id', 'user_id', 'full_name', 'birthday', 'gender', 'looking_for',
  'city', 'country', 'latitude', 'longitude',
  'photos', 'main_photo_index', 'created_at',
  'prompt_1', 'prompt_2', 'prompt_3', 'prompt_4',
  'religion', 'wants_kids', 'age_range_min', 'age_range_max', 'distance_radius',
].join(',')

function fetchBrowseProfiles(userId: string, offset: number, signal: AbortSignal) {
  return supabase
    .from('profiles')
    .select(BROWSE_FIELDS)
    .neq('user_id', userId)
    .eq('profile_complete', true)
    .or('banned.is.null,banned.eq.false')
    .order('created_at', { ascending: false })
    .range(offset, offset + PROFILE_PAGE_SIZE - 1)
    .abortSignal(signal)
}

function rankProfiles(candidates: ProfileData[], currentProfile: ProfileData | null): BrowseProfileData[] {
  return candidates
    .filter((p) => !currentProfile || isOrientationCompatible(currentProfile, p))
    .map((p) => ({
      ...p,
      compatibility: currentProfile ? calculateCompatibilityPercentage(currentProfile, p) : 0,
    }))
    .sort((a, b) => b.compatibility - a.compatibility)
}

export function useBrowseProfiles() {
  const { user } = useAuth()
  const userId = user?.id as string | undefined
  const { isPremium } = useSubscription()
  const { profile: currentProfile } = useProfile()
  const [candidatePages, setCandidatePages] = useState<ProfileData[]>([])
  const [dailyViewedProfileIds, setDailyViewedProfileIds] = useState<string[]>([])
  const [initialViewsRemaining, setInitialViewsRemaining] = useState(FREE_DAILY_PROFILE_LIMIT)
  const dailyViewedProfileIdsRef = useRef<string[]>([])
  const nextOffsetRef = useRef(0)
  const requestGenerationRef = useRef(0)
  const activeControllerRef = useRef<AbortController | null>(null)
  const hasMoreRef = useRef(true)
  const loadingMoreRef = useRef(false)
  const isPremiumRef = useRef(isPremium)
  isPremiumRef.current = isPremium
  const [usageReady, setUsageReady] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const usageKey = userId ? `browse-profile-views:${userId}:${new Date().toISOString().slice(0, 10)}` : null

  useEffect(() => {
    if (!usageKey) {
      dailyViewedProfileIdsRef.current = []
      setDailyViewedProfileIds([])
      setInitialViewsRemaining(FREE_DAILY_PROFILE_LIMIT)
      setUsageReady(true)
      return
    }

    setUsageReady(false)
    try {
      const stored = localStorage.getItem(usageKey)
      const parsed = stored ? JSON.parse(stored) : []
      const viewedIds = Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
      dailyViewedProfileIdsRef.current = viewedIds
      setDailyViewedProfileIds(viewedIds)
      setInitialViewsRemaining(Math.max(0, FREE_DAILY_PROFILE_LIMIT - viewedIds.length))
    } catch {
      dailyViewedProfileIdsRef.current = []
      setDailyViewedProfileIds([])
      setInitialViewsRemaining(FREE_DAILY_PROFILE_LIMIT)
    }
    setUsageReady(true)
  }, [usageKey])

  const recordProfileView = useCallback((profileId: string) => {
    if (!usageKey || isPremium || dailyViewedProfileIdsRef.current.includes(profileId)) return

    const next = [...dailyViewedProfileIdsRef.current, profileId]
    dailyViewedProfileIdsRef.current = next
    localStorage.setItem(usageKey, JSON.stringify(next))
    setDailyViewedProfileIds(next)
  }, [isPremium, usageKey])

  const dailyViewsRemaining = isPremium
    ? Infinity
    : Math.max(0, FREE_DAILY_PROFILE_LIMIT - dailyViewedProfileIds.length)

  useEffect(() => () => {
    requestGenerationRef.current += 1
    activeControllerRef.current?.abort()
  }, [])

  const loadPage = useCallback(async (reset = false) => {
    if (!userId) {
      setLoading(false)
      return
    }
    if (!usageReady || (!reset && (loadingMoreRef.current || !hasMoreRef.current))) return

    if (reset) activeControllerRef.current?.abort()
    const generation = reset ? ++requestGenerationRef.current : requestGenerationRef.current
    const offset = reset ? 0 : nextOffsetRef.current
    const controller = new AbortController()
    activeControllerRef.current = controller
    const timeoutId = setTimeout(() => controller.abort(), PROFILE_FETCH_TIMEOUT_MS)
    loadingMoreRef.current = true
    if (reset) setLoading(true)
    else setLoadingMore(true)

    try {
      const { data, error: err } = await fetchBrowseProfiles(userId, offset, controller.signal)
      if (generation !== requestGenerationRef.current) return
      if (err) throw err
      const page = (data as unknown as ProfileData[]) || []
      nextOffsetRef.current = offset + page.length
      hasMoreRef.current = page.length === PROFILE_PAGE_SIZE
      const unseenPage = isPremiumRef.current
        ? page
        : page.filter((candidate) => !dailyViewedProfileIdsRef.current.includes(candidate.user_id))
      setCandidatePages((previous) => reset ? unseenPage : [...previous, ...unseenPage])
      setError(null)
    } catch (err: any) {
      if (generation === requestGenerationRef.current) {
        const errorMessage = controller.signal.aborted
          ? 'Loading profiles timed out. Check your connection and try again.'
          : err?.message || (typeof err === 'string' ? err : 'Unable to load profiles. Please try again.')
        setError(errorMessage)
        console.error('Error fetching profiles:', errorMessage, err)
      }
    } finally {
      clearTimeout(timeoutId)
      if (activeControllerRef.current === controller) activeControllerRef.current = null
      if (generation === requestGenerationRef.current) {
        loadingMoreRef.current = false
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [userId, usageReady])

  useEffect(() => {
    if (!usageReady) return
    nextOffsetRef.current = 0
    hasMoreRef.current = true
    setCandidatePages([])
    setError(null)
    void loadPage(true)
  }, [userId, usageReady, usageKey, loadPage])

  const profiles = useMemo(() => {
    const ranked = rankProfiles(candidatePages, currentProfile)
    return isPremium ? ranked : ranked.slice(0, initialViewsRemaining)
  }, [candidatePages, currentProfile, isPremium, initialViewsRemaining])

  const loadMoreProfiles = useCallback(() => loadPage(), [loadPage])
  const fetchProfiles = useCallback(() => loadPage(true), [loadPage])

  useEffect(() => {
    if (initialViewsRemaining > 0 && !loading && !loadingMore && !error && candidatePages.length > 0 && profiles.length === 0 && hasMoreRef.current) {
      void loadMoreProfiles()
    }
  }, [initialViewsRemaining, loading, loadingMore, error, candidatePages.length, profiles.length, loadMoreProfiles])

  const likeProfile = useCallback(
    async (likedUserId: string, likedProfileId?: string) => {
      if (!user) throw new Error('No user logged in')

      try {
        // Create or update the like record
        const { error: err } = await supabase
          .from('likes')
          .upsert({
            user_id: user.id,
            liked_user_id: likedUserId,
            status: 'liked',
          }, {
            onConflict: 'user_id,liked_user_id'
          })

        if (err) throw err

        // Check if the other user has already liked this user (mutual like)
        const { data: mutualLike, error: checkErr } = await supabase
          .from('likes')
          .select('id, status')
          .eq('user_id', likedUserId)
          .eq('liked_user_id', user.id)
          .maybeSingle()

        if (checkErr) {
          console.warn('Warning: could not check for mutual like:', checkErr.message)
        }

        // If mutual like found, update both records to 'matched'
        if (mutualLike && (mutualLike.status === 'liked' || mutualLike.status === 'matched')) {
          // Update both records in parallel for better atomicity
          const [updateRes1, updateRes2] = await Promise.all([
            supabase
              .from('likes')
              .update({ status: 'matched' })
              .eq('user_id', likedUserId)
              .eq('liked_user_id', user.id),
            supabase
              .from('likes')
              .update({ status: 'matched' })
              .eq('user_id', user.id)
              .eq('liked_user_id', likedUserId),
          ])

          const updateErr1 = updateRes1.error
          const updateErr2 = updateRes2.error

          if (updateErr1 || updateErr2) {
            console.warn('Warning: could not fully update mutual match status:', {
              updateErr1: updateErr1?.message,
              updateErr2: updateErr2?.message,
            })
          }

          // Create match notifications for both users
          try {
            await Promise.all([
              supabase.from('notifications').insert({
                recipient_id: likedUserId,
                from_user_id: user.id,
                type: 'match',
              }),
              supabase.from('notifications').insert({
                recipient_id: user.id,
                from_user_id: likedUserId,
                type: 'match',
              }),
            ])
          } catch (err) {
            console.warn('Warning: match notifications not created:', err)
          }
        }

        // Create like notification
        if (likedProfileId) {
          try {
            await supabase.from('notifications').insert({
              recipient_id: likedUserId,
              liker_id: user.id,
              liked_profile_id: likedProfileId,
              type: 'like',
            })
          } catch (notifErr) {
            console.warn('Warning: like notification not created:', notifErr)
          }
        }
      } catch (err: any) {
        console.error('Error liking profile:', err instanceof Error ? err.message : JSON.stringify(err))
        throw err
      }
    },
    [user]
  )

  const dislikeProfile = useCallback(
    async (likedUserId: string) => {
      if (!user) throw new Error('No user logged in')

      try {
        const { error: err } = await supabase
          .from('likes')
          .upsert({
            user_id: user.id,
            liked_user_id: likedUserId,
            status: 'disliked',
          }, {
            onConflict: 'user_id,liked_user_id'
          })

        if (err) throw err
      } catch (err: any) {
        console.error('Error disliking profile:', err instanceof Error ? err.message : JSON.stringify(err))
        throw err
      }
    },
    [user]
  )

  const superLikeProfile = useCallback(
    async (likedUserId: string, likedProfileId?: string) => {
      if (!user) throw new Error('No user logged in')

      try {
        // Create or update the like record
        const { error: err } = await supabase
          .from('likes')
          .upsert({
            user_id: user.id,
            liked_user_id: likedUserId,
            status: 'liked',
          }, {
            onConflict: 'user_id,liked_user_id'
          })

        if (err) throw err

        // Check if the other user has already liked this user (mutual like)
        const { data: mutualLike, error: checkErr } = await supabase
          .from('likes')
          .select('id, status')
          .eq('user_id', likedUserId)
          .eq('liked_user_id', user.id)
          .maybeSingle()

        if (checkErr) {
          console.warn('Warning: could not check for mutual like:', checkErr.message)
        }

        // If mutual like found, update both records to 'matched'
        if (mutualLike && (mutualLike.status === 'liked' || mutualLike.status === 'matched')) {
          // Update both records in parallel for better atomicity
          const [updateRes1, updateRes2] = await Promise.all([
            supabase
              .from('likes')
              .update({ status: 'matched' })
              .eq('user_id', likedUserId)
              .eq('liked_user_id', user.id),
            supabase
              .from('likes')
              .update({ status: 'matched' })
              .eq('user_id', user.id)
              .eq('liked_user_id', likedUserId),
          ])

          const updateErr1 = updateRes1.error
          const updateErr2 = updateRes2.error

          if (updateErr1 || updateErr2) {
            console.warn('Warning: could not fully update mutual match status:', {
              updateErr1: updateErr1?.message,
              updateErr2: updateErr2?.message,
            })
          }

          // Create match notifications for both users
          try {
            await Promise.all([
              supabase.from('notifications').insert({
                recipient_id: likedUserId,
                from_user_id: user.id,
                type: 'match',
              }),
              supabase.from('notifications').insert({
                recipient_id: user.id,
                from_user_id: likedUserId,
                type: 'match',
              }),
            ])
          } catch (err) {
            console.warn('Warning: match notifications not created:', err)
          }
        }

        // Create like notification
        if (likedProfileId) {
          try {
            await supabase.from('notifications').insert({
              recipient_id: likedUserId,
              liker_id: user.id,
              liked_profile_id: likedProfileId,
              type: 'like',
            })
          } catch (notifErr) {
            console.warn('Warning: like notification not created:', notifErr)
          }
        }
      } catch (err: any) {
        console.error('Error super liking profile:', err instanceof Error ? err.message : JSON.stringify(err))
        throw err
      }
    },
    [user]
  )

  return {
    profiles,
    loading,
    loadingMore,
    hasMoreProfiles: hasMoreRef.current,
    error,
    fetchProfiles,
    loadMoreProfiles,
    likeProfile,
    dislikeProfile,
    superLikeProfile,
    recordProfileView,
    dailyViewsRemaining,
    freeDailyProfileLimit: FREE_DAILY_PROFILE_LIMIT,
    isPremium,
  }
}
