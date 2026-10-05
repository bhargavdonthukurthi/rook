import 'package:firebase_auth/firebase_auth.dart' as firebase_auth;
import 'package:flutter/foundation.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/models.dart';
import '../utils/error_sanitizer.dart';
import 'api_client.dart';
import 'session.dart';

class AuthService extends ChangeNotifier {
  AuthUser? get current => Session.user;
  bool get isSignedIn => Session.isSignedIn;
  bool get hasActiveOrg => Session.hasOrg;
  List<OrgRef> get orgs => Session.orgs;
  String? get role => Session.role;
  bool get isAdmin => Session.canManage;

  Future<void> init() async {
    ApiClient.onUnauthorized = signOut;
    final prefs = await SharedPreferences.getInstance();

    Session.accessToken = prefs.getString('api_access_token');
    Session.refreshToken = prefs.getString('api_refresh_token');
    Session.refreshSessionId = prefs.getString('api_refresh_session_id');
    ApiClient.setAccessToken(Session.accessToken);
    if (Session.accessToken == null) return;
    try {
      await _loadIdentity(prefs);
    } catch (_) {
      if (Session.refreshToken == null || Session.refreshSessionId == null) {
        await signOut();
        return;
      }
      try {
        final response = await ApiClient.post('/auth/refresh', body: {
          'session_id': Session.refreshSessionId,
          'refresh_token': Session.refreshToken,
        }) as Map<String, dynamic>;
        await _applyTokens(response['tokens'] as Map<String, dynamic>, prefs);
        await _loadIdentity(prefs);
      } catch (_) {
        await signOut();
      }
    }
  }

  Future<String?> signIn(String email, String password) async {
    try {
      final response = await ApiClient.post('/auth/login', body: {
        'email': email.trim(),
        'password': password,
      }) as Map<String, dynamic>;
      await _applyLogin(response);
      return null;
    } catch (e, stack) {
      ErrorSanitizer.log(e, stack, 'AuthService.signIn');
      return ErrorSanitizer.format(e, context: ErrorContext.auth);
    }
  }

  /// Signs in with Google via Firebase, then exchanges the resulting Firebase
  /// ID token for the backend's own JWT/refresh pair (same shape as every
  /// other login method) via `/auth/firebase/exchange`.
  Future<String?> signInWithFirebase() async {
    try {
      firebase_auth.UserCredential userCredential;
      if (kIsWeb) {
        // google_sign_in's access token isn't scoped to Firebase's own
        // auto-created OAuth client on web, which makes signInWithCredential
        // fail with an audience mismatch. signInWithPopup handles the OAuth
        // exchange internally with the correct client instead.
        userCredential = await firebase_auth.FirebaseAuth.instance
            .signInWithPopup(firebase_auth.GoogleAuthProvider());
      } else {
        final googleUser = await GoogleSignIn().signIn();
        if (googleUser == null) return null; // user cancelled the picker
        final googleAuth = await googleUser.authentication;
        final credential = firebase_auth.GoogleAuthProvider.credential(
          accessToken: googleAuth.accessToken,
          idToken: googleAuth.idToken,
        );
        userCredential =
            await firebase_auth.FirebaseAuth.instance.signInWithCredential(credential);
      }
      final idToken = await userCredential.user?.getIdToken();
      if (idToken == null) return 'Google sign-in did not return an identity token';
      final response = await ApiClient.post('/auth/firebase/exchange', body: {
        'id_token': idToken,
      }) as Map<String, dynamic>;
      await _applyLogin(response);
      return null;
    } on firebase_auth.FirebaseAuthException catch (e, stack) {
      ErrorSanitizer.log(e, stack, 'AuthService.signInWithFirebase');
      if (e.code == 'popup-closed-by-user' || e.code == 'cancelled') {
        return null;
      }
      return 'Google sign-in was unable to complete. Please try again.';
    } catch (e, stack) {
      ErrorSanitizer.log(e, stack, 'AuthService.signInWithFirebase');
      return ErrorSanitizer.format(e, context: ErrorContext.auth);
    }
  }

  Future<void> _applyLogin(Map<String, dynamic> response) async {
    final prefs = await SharedPreferences.getInstance();
    await _applyTokens(response['tokens'] as Map<String, dynamic>, prefs);
    _setIdentity(response['user'] as Map<String, dynamic>, response['organizations'] as List<dynamic>, prefs);
    notifyListeners();
  }

  Future<void> _applyTokens(Map<String, dynamic> tokens, SharedPreferences prefs) async {
    Session.accessToken = tokens['access_token'] as String?;
    Session.refreshToken = tokens['refresh_token'] as String?;
    Session.refreshSessionId = tokens['session_id'] as String?;
    ApiClient.setAccessToken(Session.accessToken);
    await prefs.setString('api_access_token', Session.accessToken ?? '');
    await prefs.setString('api_refresh_token', Session.refreshToken ?? '');
    await prefs.setString('api_refresh_session_id', Session.refreshSessionId ?? '');
  }

  Future<void> _loadIdentity(SharedPreferences prefs) async {
    final response = await ApiClient.get('/auth/me') as Map<String, dynamic>;
    _setIdentity(response['user'] as Map<String, dynamic>, response['organizations'] as List<dynamic>, prefs);
    notifyListeners();
  }

  void _setIdentity(Map<String, dynamic> user, List<dynamic> orgs, SharedPreferences prefs) {
    Session.user = AuthUser(
      id: (user['id'] as num).toInt(),
      username: (user['username'] ?? '') as String,
      displayName: (user['display_name'] ?? '') as String,
      email: (user['email'] ?? '') as String,
      isSuperAdmin: ((user['is_super_admin'] as num?)?.toInt() ?? 0) == 1,
    );
    Session.orgs = orgs.map((row) => OrgRef.fromRow(row as Map<String, dynamic>)).toList();
    final savedOrgId = prefs.getInt('session_org_id');
    final selected = savedOrgId == null ? null : Session.orgs.where((org) => org.id == savedOrgId).firstOrNull;
    final active = selected ?? (Session.orgs.length == 1 ? Session.orgs.first : null);
    Session.orgId = active?.id;
    Session.role = active?.role;
    if (active != null) {
      final savedCurrency = prefs.getString('session_org_currency_${active.id}');
      if (savedCurrency != null && savedCurrency.isNotEmpty) {
        Session.cachedCurrency = savedCurrency;
      }
    }
  }

  Future<void> selectOrg(int orgId) async {
    final match = Session.orgs.where((org) => org.id == orgId);
    if (match.isEmpty) return;
    Session.orgId = match.first.id;
    Session.role = match.first.role;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt('session_org_id', orgId);
    final savedCurrency = prefs.getString('session_org_currency_$orgId');
    if (savedCurrency != null && savedCurrency.isNotEmpty) {
      Session.cachedCurrency = savedCurrency;
    }
    notifyListeners();
  }

  Future<void> refreshOrgs({int? activate}) async {
    final response = await ApiClient.get('/auth/me') as Map<String, dynamic>;
    final prefs = await SharedPreferences.getInstance();
    _setIdentity(response['user'] as Map<String, dynamic>, response['organizations'] as List<dynamic>, prefs);
    if (activate != null) await selectOrg(activate);
    notifyListeners();
  }

  Future<void> signOut() async {
    final sessionId = Session.refreshSessionId;
    try {
      if (sessionId != null && Session.accessToken != null) {
        await ApiClient.post('/auth/logout', body: {'session_id': sessionId});
      }
    } catch (_) {
      // Local sign-out must still succeed if the backend is unavailable.
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('api_access_token');
    await prefs.remove('api_refresh_token');
    await prefs.remove('api_refresh_session_id');
    await prefs.remove('session_org_id');
    Session.clear();
    ApiClient.setAccessToken(null);
    notifyListeners();
  }
}
