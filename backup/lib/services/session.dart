import '../models/models.dart';

/// Process-global session state. Set on login, cleared on logout.
/// Database methods read `Session.orgId` to scope all queries.
class Session {
  static AuthUser? user;
  static int? orgId;
  static String? role; // 'owner' | 'admin' | 'member' | 'viewer'
  static List<OrgRef> orgs = const [];
  static Organization? currentOrg;
  static String cachedCurrency = 'AED';
  static String? accessToken;
  static String? refreshToken;
  static String? refreshSessionId;

  static bool get isSignedIn => user != null;
  static bool get hasOrg => orgId != null;

  /// Returns synchronous company currency without awaiting network requests.
  static String get currency {
    if (currentOrg != null && currentOrg!.currency.trim().isNotEmpty) {
      return currentOrg!.currency.trim();
    }
    return cachedCurrency;
  }

  /// Configured standard hours per day for the organization (default 8.0).
  static double get standardHoursPerDay =>
      currentOrg?.standardHoursPerDay ?? 8.0;

  /// Configured standard hours per week for the organization (default 40.0).
  static double get standardHoursPerWeek =>
      currentOrg?.standardHoursPerWeek ?? 40.0;

  /// Throws if no org is selected — call from any Database method that
  /// requires an org context.
  static int requireOrgId() {
    final id = orgId;
    if (id == null) {
      throw StateError(
          'No active organization. User must select or create one first.');
    }
    return id;
  }

  /// True if current role is one of the given roles, or user is super-admin.
  static bool hasRole(List<String> roles) {
    if (user?.isSuperAdmin == true) return true;
    final r = role;
    return r != null && roles.contains(r);
  }

  static bool get canManage => hasRole(['owner', 'admin']);
  static bool get canEdit => hasRole(['owner', 'admin', 'member']);

  static void clear() {
    user = null;
    orgId = null;
    role = null;
    orgs = const [];
    currentOrg = null;
    cachedCurrency = 'AED';
    accessToken = null;
    refreshToken = null;
    refreshSessionId = null;
  }
}
