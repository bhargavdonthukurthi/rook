import 'package:flutter/foundation.dart';
import '../models/models.dart';
import 'database.dart';
import 'session.dart';

class AuthService extends ChangeNotifier {
  AuthUser? get current => Session.user;
  bool get isSignedIn => Session.isSignedIn;
  bool get hasActiveOrg => Session.hasOrg;
  List<OrgRef> get orgs => Session.orgs;
  String? get role => Session.role;

  /// Legacy alias — true for owner/admin/super-admin.
  bool get isAdmin => Session.canManage;

  Future<void> init() async {
    // No persistent session yet — user logs in each app start.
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
      notifyListeners();
      return null;
    } catch (e) {
      return 'Sign-in failed: $e';
    }
  }

  /// Switch the active org (must be one the user is a member of).
  void selectOrg(int orgId) {
    final match = Session.orgs.where((o) => o.id == orgId);
    if (match.isEmpty) return;
    Session.orgId = match.first.id;
    Session.role = match.first.role;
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
      }
    }
    notifyListeners();
  }

  Future<void> signOut() async {
    Session.clear();
    notifyListeners();
  }
}
