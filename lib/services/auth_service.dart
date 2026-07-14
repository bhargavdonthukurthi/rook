import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../config.dart';
import '../models/models.dart';
import 'database.dart';
import 'session.dart';
import 'turso_client.dart';

class AuthService extends ChangeNotifier {
  AuthUser? get current => Session.user;
  bool get isSignedIn => Session.isSignedIn;
  bool get hasActiveOrg => Session.hasOrg;
  List<OrgRef> get orgs => Session.orgs;
  String? get role => Session.role;

  /// Legacy alias — true for owner/admin/super-admin.
  bool get isAdmin => Session.canManage;

  Future<void> init() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      
      // 1. Check Zoho Refresh Token Flow
      final refreshToken = prefs.getString('zoho_refresh_token');
      final savedEmail = prefs.getString('zoho_user_email');
      final savedAccountsUrl = prefs.getString('zoho_accounts_url') ?? Config.zohoAccountsUrl;
      
      if (refreshToken != null && savedEmail != null) {
        final response = await http.post(
          Uri.parse('$savedAccountsUrl/oauth/v2/token'),
          body: {
            'refresh_token': refreshToken,
            'client_id': Config.zohoClientId,
            'client_secret': Config.zohoClientSecret,
            'grant_type': 'refresh_token',
          },
        );
        if (response.statusCode == 200) {
          final tokenData = jsonDecode(response.body) as Map<String, dynamic>;
          final accessToken = tokenData['access_token'] as String;
          
          final profileResponse = await http.get(
            Uri.parse('$savedAccountsUrl/oauth/v2/userinfo'),
            headers: {'Authorization': 'Zoho-oauthtoken $accessToken'},
          );
          if (profileResponse.statusCode == 200) {
            final profileData = jsonDecode(profileResponse.body) as Map<String, dynamic>;
            final email = profileData['email'] as String;
            final name = profileData['display_name'] ?? profileData['name'] ?? email.split('@').first;
            
            await signInWithZoho(
              email: email,
              displayName: name,
              username: email.split('@').first,
            );
            return;
          }
        }
      }
      
      // 2. Check Standard Session Flow
      final userId = prefs.getInt('session_user_id');
      if (userId != null) {
        final userRows = await TursoClient.query(
          'SELECT id, username, display_name, email, is_super_admin, status FROM users WHERE id = ? LIMIT 1',
          [userId]
        );
        if (userRows.isNotEmpty && userRows.first['status'] == 'active') {
          final r = userRows.first;
          final user = AuthUser(
            id: r['id'] as int,
            username: (r['username'] ?? '') as String,
            displayName: (r['display_name'] ?? '') as String,
            email: (r['email'] ?? '') as String,
            isSuperAdmin: ((r['is_super_admin'] as int?) ?? 0) == 1,
          );
          Session.user = user;
          Session.orgs = await Database.listOrgsForUser(user.id);
          
          final savedOrgId = prefs.getInt('session_org_id');
          if (savedOrgId != null) {
            final match = Session.orgs.where((o) => o.id == savedOrgId);
            if (match.isNotEmpty) {
              Session.orgId = match.first.id;
              Session.role = match.first.role;
            }
          }
          if (Session.orgId == null && Session.orgs.isNotEmpty) {
            Session.orgId = Session.orgs.first.id;
            Session.role = Session.orgs.first.role;
          }
          notifyListeners();
        }
      }
    } catch (_) {}
  }

  Future<String?> signIn(String username, String password) async {
    try {
      final user = await Database.authenticate(username, password);
      if (user == null) return 'Invalid username or password.';
      Session.user = user;

      final orgs = await Database.listOrgsForUser(user.id);
      Session.orgs = orgs;
      if (orgs.length == 1) {
        Session.orgId = orgs.first.id;
        Session.role = orgs.first.role;
      } else {
        Session.orgId = null;
        Session.role = null;
      }
      
      final prefs = await SharedPreferences.getInstance();
      await prefs.setInt('session_user_id', user.id);
      if (Session.orgId != null) {
        await prefs.setInt('session_org_id', Session.orgId!);
      }
      
      notifyListeners();
      return null;
    } catch (e) {
      return 'Sign-in failed: $e';
    }
  }

  Future<String?> signInWithZoho({
    required String email,
    required String displayName,
    required String username,
  }) async {
    try {
      var user = await Database.getUserByEmail(email);
      user ??= await Database.provisionUser(
        email: email,
        displayName: displayName,
        username: username,
      );
      Session.user = user;

      final orgs = await Database.listOrgsForUser(user.id);
      Session.orgs = orgs;
      if (orgs.length == 1) {
        Session.orgId = orgs.first.id;
        Session.role = orgs.first.role;
      } else {
        Session.orgId = null;
        Session.role = null;
      }
      
      final prefs = await SharedPreferences.getInstance();
      await prefs.setInt('session_user_id', user.id);
      if (Session.orgId != null) {
        await prefs.setInt('session_org_id', Session.orgId!);
      }
      
      notifyListeners();
      return null;
    } catch (e) {
      return 'Zoho sign-in failed: $e';
    }
  }

  /// Switch the active org (must be one the user is a member of).
  Future<void> selectOrg(int orgId) async {
    final match = Session.orgs.where((o) => o.id == orgId);
    if (match.isEmpty) return;
    Session.orgId = match.first.id;
    Session.role = match.first.role;
    
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt('session_org_id', orgId);
    
    notifyListeners();
  }

  /// Called after createOrg so the new org becomes the active one.
  Future<void> refreshOrgs({int? activate}) async {
    final user = Session.user;
    if (user == null) return;
    Session.orgs = await Database.listOrgsForUser(user.id);
    if (activate != null) {
      final match = Session.orgs.where((o) => o.id == activate);
      if (match.isNotEmpty) {
        Session.orgId = match.first.id;
        Session.role = match.first.role;
        
        final prefs = await SharedPreferences.getInstance();
        await prefs.setInt('session_org_id', activate);
      }
    }
    notifyListeners();
  }

  Future<void> signOut() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.clear();
    Session.clear();
    notifyListeners();
  }
}
