import { ApiError } from "../api/errors";
export function googleConfigured(): boolean {
  return Boolean(
    import.meta.env.VITE_FIREBASE_API_KEY &&
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN &&
    import.meta.env.VITE_FIREBASE_PROJECT_ID &&
    import.meta.env.VITE_FIREBASE_APP_ID,
  );
}
export async function googleIdToken(): Promise<string | null> {
  if (!googleConfigured())
    throw new ApiError(
      503,
      "Google sign-in is unavailable for this installation. Use your password.",
    );
  const [
    { getApps, initializeApp },
    {
      getAuth,
      GoogleAuthProvider,
      signInWithPopup,
      setPersistence,
      inMemoryPersistence,
      signOut,
    },
  ] = await Promise.all([import("firebase/app"), import("firebase/auth")]);
  const app =
    getApps().find((app) => app.name === "solohq-identity") ??
    initializeApp(
      {
        apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
        authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
        projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
        appId: import.meta.env.VITE_FIREBASE_APP_ID,
      },
      "solohq-identity",
    );
  const auth = getAuth(app);
  await setPersistence(auth, inMemoryPersistence);
  try {
    const result = await signInWithPopup(auth, new GoogleAuthProvider());
    return await result.user.getIdToken();
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? error.code
        : undefined;
    if (
      code === "auth/popup-closed-by-user" ||
      code === "auth/cancelled-popup-request" ||
      code === "auth/user-cancelled"
    )
      return null;
    throw new ApiError(
      503,
      "Google sign-in was unable to complete. Please try again.",
    );
  } finally {
    try {
      await signOut(auth);
    } catch {
      /* Backend session remains authoritative. */
    }
  }
}
