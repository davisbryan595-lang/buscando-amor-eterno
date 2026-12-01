'use client'

import React, { createContext, useContext, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'

interface AuthContextType {
  user: any | null
  session: any | null
  loading: boolean
  isLoading: boolean
  error: string | null
  retryAuth: () => Promise<void>
  getSession: () => Promise<any>
  signUp: (email: string, password: string) => Promise<void>
  signIn: (email: string, password: string) => Promise<void>
  signOut: () => Promise<void>
  signInWithOAuth: (provider: 'google' | 'apple') => Promise<void>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<any | null>(null)
  const [session, setSession] = useState<any | null>(null)
  const [loading, setLoading] = useState(true)
  const [authError, setAuthError] = useState<string | null>(null)

  useEffect(() => {
    let isMounted = true
    let timeoutId: NodeJS.Timeout

    const initializeAuth = async () => {
      try {
        // Get existing session from localStorage (persisted across page refreshes)
        const { data: { session: sessionData }, error } = await supabase.auth.getSession()

        if (error) {
          // If refresh token is invalid/missing, clear session from storage
          if (error.message?.includes('Refresh Token') || error.message?.includes('session')) {
            console.warn('Session expired or refresh token invalid, clearing auth state')
            await supabase.auth.signOut({ scope: 'local' })
            if (isMounted) {
              setSession(null)
              setUser(null)
            }
            return
          }
          throw error
        }

        if (isMounted) {
          setSession(sessionData)
          setUser(sessionData?.user ?? null)
          setAuthError(null)
        }
      } catch (error) {
        console.error('Error initializing auth:', error)
        if (isMounted) {
          setSession(null)
          setUser(null)
          setAuthError('Unable to verify your session. Check your connection and try again.')
        }
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    // Fallback timeout in case getSession() hangs (e.g. network issue)
    timeoutId = setTimeout(() => {
      if (isMounted) {
        console.warn('Auth initialization timeout')
        setAuthError('Session verification timed out. Check your connection and try again.')
        setLoading(false)
      }
    }, 8000)

    initializeAuth().then(() => {
      if (isMounted) {
        clearTimeout(timeoutId)
      }
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, sessionData) => {
      if (isMounted) {
        // If auth state has changed to null/undefined, clear session
        if (!sessionData) {
          setSession(null)
          setUser(null)
          return
        }

        setSession(sessionData)
        setUser(sessionData?.user ?? null)
        setAuthError(null)

        if ((event === 'SIGNED_IN' || event === 'USER_UPDATED') && sessionData?.user) {
          try {
            const { data: existingUser, error: checkError } = await supabase
              .from('users')
              .select('id')
              .eq('id', sessionData.user.id)
              .maybeSingle()

            if (checkError && checkError.code !== 'PGRST116') {
              throw checkError
            }

            if (!existingUser) {
              const { error: userError } = await supabase.from('users').insert({
                id: sessionData.user.id,
                email: sessionData.user.email || '',
              })

              if (userError && userError.code !== 'PGRST103') throw userError

            }
          } catch (err) {
            console.error('Error creating user profile:', err instanceof Error ? err.message : JSON.stringify(err))
          }
        }
      }
    })

    return () => {
      isMounted = false
      clearTimeout(timeoutId)
      subscription?.unsubscribe()
    }
  }, [])

  const signUp = async (email: string, password: string) => {
    try {
      // Wrap auth request with timeout to prevent hanging
      const signUpPromise = supabase.auth.signUp({
        email,
        password,
      })

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Sign up request timed out - please try again')), 60000)
      )

      const { data, error } = await Promise.race([signUpPromise, timeoutPromise]) as any
      if (error) throw error

      // Create the user record in the database
      if (data.user) {
        try {
          // Create user record with upsert to avoid conflicts
          const { error: userError } = await supabase.from('users').upsert({
            id: data.user.id,
            email: email,
          })

          if (userError && userError.code !== 'PGRST103') {
            console.error('Error creating user profile:', userError.message || JSON.stringify(userError))
            // Don't throw - account is already created in auth
          }

        } catch (err) {
          console.error('Error in user setup:', err)
          // Don't throw - account is already created in auth
        }
      }
    } catch (err: any) {
      throw err
    }
  }

  const signIn = async (email: string, password: string) => {
    try {
      // Wrap auth request with timeout to prevent hanging
      const signInPromise = supabase.auth.signInWithPassword({
        email,
        password,
      })

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Login request timed out - please try again')), 60000)
      )

      const { data, error } = await Promise.race([signInPromise, timeoutPromise]) as any
      if (error) throw error
    } catch (err: any) {
      throw err
    }
  }

  const signOut = async () => {
    try {
      const signOutPromise = supabase.auth.signOut({ scope: 'local' })
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Sign out request timed out')), 5000)
      )

      const result = await Promise.race([signOutPromise, timeoutPromise]) as any
      if (result?.error) throw result.error

      setSession(null)
      setUser(null)
    } catch (err) {
      console.error('Error signing out:', err)
      setSession(null)
      setUser(null)
    }
  }

  const signInWithOAuth = async (provider: 'google' | 'apple') => {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${typeof window !== 'undefined' ? window.location.origin : ''}/onboarding`,
      },
    })
    if (error) throw error

    // OAuth sign in will redirect, but we should ensure user record exists
    // This will be handled in the useEffect when auth state changes
  }

  const retryAuth = async () => {
    setLoading(true)
    setAuthError(null)
    let timeoutId: ReturnType<typeof setTimeout>
    try {
      const timeout = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Session verification timed out')), 8000)
      })
      const sessionRequest = supabase.auth.getSession()
      const { data: { session: currentSession }, error } = await Promise.race([sessionRequest, timeout])
      if (error) throw error
      setSession(currentSession)
      setUser(currentSession?.user ?? null)
    } catch (err) {
      console.error('Error retrying session verification:', err)
      setAuthError(err instanceof Error && err.message.includes('timed out')
        ? 'Session verification timed out. Check your connection and try again.'
        : 'Unable to verify your session. Check your connection and try again.')
    } finally {
      clearTimeout(timeoutId!)
      setLoading(false)
    }
  }

  const getSession = async () => {
    try {
      const { data: { session: currentSession }, error } = await supabase.auth.getSession()

      if (error) {
        // If refresh token is invalid, sign out
        if (error.message?.includes('Refresh Token')) {
          console.warn('Invalid refresh token, signing out')
          await supabase.auth.signOut({ scope: 'local' })
          setSession(null)
          setUser(null)
          return null
        }
        throw error
      }

      return currentSession
    } catch (err) {
      console.error('Error getting session:', err)
      setSession(null)
      setUser(null)
      return null
    }
  }

  return (
    <AuthContext.Provider value={{ user, session, loading, isLoading: loading, error: authError, retryAuth, getSession, signUp, signIn, signOut, signInWithOAuth }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider')
  }
  return context
}
