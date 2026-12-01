import { useCallback, useState, useEffect } from 'react'
import { useAuth } from '@/context/auth-context'
import { supabase } from '@/lib/supabase'
import { toast } from 'sonner'

export interface ProfileData {
  id: string
  user_id: string
  full_name: string | null
  birthday: string | null
  gender: string | null
  looking_for: string | null
  city: string | null
  country: string | null
  latitude: number | null
  longitude: number | null
  photos: string[] | null
  main_photo_index: number | null
  prompt_1: string | null
  prompt_2: string | null
  prompt_3: string | null
  prompt_4: string | null
  prompt_5: string | null
  prompt_6: string | null
  love_language: string | null
  relationship_type: string | null
  age_range_min: number | null
  age_range_max: number | null
  distance_radius: number | null
  height_cm: number | null
  religion: string | null
  wants_kids: string | null
  smoking: string | null
  drinking: string | null
  dealbreakers: string[] | null
  profile_complete: boolean
  created_at: string
  updated_at: string
}

const PROFILE_FETCH_TIMEOUT_MS = 12000
const profileCache = new Map<string, ProfileData | null>()
const profileRequests = new Map<string, Promise<ProfileData | null>>()
const profileListeners = new Map<string, Set<(profile: ProfileData | null) => void>>()

function publishProfile(userId: string, profile: ProfileData | null) {
  profileCache.set(userId, profile)
  profileListeners.get(userId)?.forEach((listener) => listener(profile))
}

function loadProfile(userId: string) {
  const activeRequest = profileRequests.get(userId)
  if (activeRequest) return activeRequest

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), PROFILE_FETCH_TIMEOUT_MS)
  const request = Promise.resolve(supabase
    .from('profiles')
    .select('*')
    .eq('user_id', userId)
    .abortSignal(controller.signal)
    .maybeSingle())
    .then(({ data, error: err }) => {
      if (err) throw err
      const profile = data as ProfileData | null
      publishProfile(userId, profile)
      return profile
    })
    .finally(() => {
      clearTimeout(timeoutId)
      profileRequests.delete(userId)
    })

  profileRequests.set(userId, request)
  return request
}

export function useProfile() {
  const { user } = useAuth()
  const userId = user?.id as string | undefined
  const [profile, setProfile] = useState<ProfileData | null>(null)
  const [loading, setLoading] = useState(Boolean(userId))
  const [error, setError] = useState<string | null>(null)

  const fetchProfile = useCallback(async () => {
    if (!userId) return

    setLoading(true)
    try {
      if (profileCache.has(userId)) {
        setProfile(profileCache.get(userId) ?? null)
        setError(null)
        return
      }

      setProfile(await loadProfile(userId))
      setError(null)
    } catch (err: any) {
      const errorMessage = err?.name === 'AbortError'
        ? 'Profile loading timed out. Check your connection and try again.'
        : err?.message || (typeof err === 'string' ? err : 'Failed to fetch your profile.')
      setError(errorMessage)
      console.error('Error fetching profile:', errorMessage, err)
    } finally {
      setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    if (!userId) {
      setProfile(null)
      setError(null)
      setLoading(false)
      return
    }

    setProfile(null)
    setError(null)
    const listeners = profileListeners.get(userId) || new Set()
    const listener = (nextProfile: ProfileData | null) => setProfile(nextProfile)
    listeners.add(listener)
    profileListeners.set(userId, listeners)

    if (profileCache.has(userId)) {
      setProfile(profileCache.get(userId) ?? null)
      setError(null)
      setLoading(false)
    } else {
      setLoading(true)
      loadProfile(userId)
        .then((nextProfile) => {
          setProfile(nextProfile)
          setError(null)
        })
        .catch((err: any) => {
          const errorMessage = err?.name === 'AbortError'
            ? 'Profile loading timed out. Check your connection and try again.'
            : err?.message || (typeof err === 'string' ? err : 'Failed to fetch your profile.')
          setError(errorMessage)
          console.error('Error fetching profile:', errorMessage, err)
        })
        .finally(() => setLoading(false))
    }

    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) profileListeners.delete(userId)
    }
  }, [userId])

  const createProfile = useCallback(
    async (data: Partial<ProfileData>) => {
      if (!user) throw new Error('No user logged in')

      try {
        // Try insert first (faster for new profiles)
        const { data: newProfile, error: insertErr } = await supabase
          .from('profiles')
          .insert({
            user_id: user.id,
            ...data,
          })
          .select()
          .single()

        // If insert fails with duplicate key, update instead
        if (insertErr?.code === '23505') {
          const { data: updatedProfile, error: updateErr } = await supabase
            .from('profiles')
            .update(data)
            .eq('user_id', user.id)
            .select()
            .single()

          if (updateErr) throw updateErr
          publishProfile(user.id, updatedProfile as ProfileData)
          return updatedProfile as ProfileData
        }

        if (insertErr) throw insertErr
        publishProfile(user.id, newProfile as ProfileData)
        return newProfile as ProfileData
      } catch (err: any) {
        const errorMessage = err?.message || (typeof err === 'string' ? err : 'Failed to create profile')
        setError(errorMessage)
        throw err
      }
    },
    [user]
  )

  const updateProfile = useCallback(
    async (data: Partial<ProfileData>) => {
      if (!user) throw new Error('No user logged in')

      try {
        const { data: updatedProfile, error: err } = await supabase
          .from('profiles')
          .update(data)
          .eq('user_id', user.id)
          .select()
          .single()

        if (err) throw err
        publishProfile(user.id, updatedProfile as ProfileData)
        return updatedProfile as ProfileData
      } catch (err: any) {
        const errorMessage = err?.message || (typeof err === 'string' ? err : 'Failed to update profile')
        setError(errorMessage)
        throw err
      }
    },
    [user]
  )

  const uploadPhoto = useCallback(
    async (file: File, index: number) => {
      if (!user) throw new Error('No user logged in')

      try {
        const fileName = `${user.id}/${Date.now()}-${file.name}`
        const { error: uploadErr } = await supabase.storage
          .from('profile-photos')
          .upload(fileName, file, { upsert: true })

        if (uploadErr) throw uploadErr

        const { data: { publicUrl } } = supabase.storage
          .from('profile-photos')
          .getPublicUrl(fileName)

        // If profile exists, update it with the new photo
        if (profile) {
          const currentPhotos = profile.photos || []
          const newPhotos = [...currentPhotos]
          newPhotos[index] = publicUrl
          await updateProfile({ photos: newPhotos } as any)
        }

        return publicUrl
      } catch (err: any) {
        const errorMessage = err?.message || (typeof err === 'string' ? err : 'Failed to upload photo')
        setError(errorMessage)
        throw err
      }
    },
    [user, profile, updateProfile]
  )

  const uploadPhotoOnly = useCallback(
    async (file: File) => {
      if (!user) throw new Error('No user logged in')

      try {
        const fileName = `${user.id}/${Date.now()}-${file.name}`
        const { error: uploadErr } = await supabase.storage
          .from('profile-photos')
          .upload(fileName, file, { upsert: true })

        if (uploadErr) throw uploadErr

        const { data: { publicUrl } } = supabase.storage
          .from('profile-photos')
          .getPublicUrl(fileName)

        return publicUrl
      } catch (err: any) {
        const errorMessage = err?.message || (typeof err === 'string' ? err : 'Failed to upload photo')
        setError(errorMessage)
        throw err
      }
    },
    [user]
  )

  const deletePhoto = useCallback(
    async (index: number) => {
      if (!profile?.photos || !profile.photos[index]) return

      try {
        const newPhotos = profile.photos.filter((_, i) => i !== index)
        await updateProfile({
          photos: newPhotos,
          main_photo_index:
            profile.main_photo_index === index ? 0 : profile.main_photo_index,
        } as any)
      } catch (err: any) {
        const errorMessage = err?.message || (typeof err === 'string' ? err : 'Failed to delete photo')
        setError(errorMessage)
        throw err
      }
    },
    [user, profile, updateProfile]
  )

  const reorderPhotos = useCallback(
    async (newPhotos: string[]) => {
      await updateProfile({ photos: newPhotos } as any)
    },
    [updateProfile]
  )

  const setMainPhoto = useCallback(
    async (index: number) => {
      await updateProfile({ main_photo_index: index } as any)
    },
    [updateProfile]
  )

  return {
    profile,
    loading,
    error,
    fetchProfile,
    createProfile,
    updateProfile,
    uploadPhoto,
    uploadPhotoOnly,
    deletePhoto,
    reorderPhotos,
    setMainPhoto,
  }
}
