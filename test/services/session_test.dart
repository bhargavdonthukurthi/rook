import 'package:flutter_test/flutter_test.dart';
import 'package:business_saas/services/session.dart';
import 'package:business_saas/models/models.dart';

void main() {
  group('Session Role Authorization', () {
    setUp(() {
      Session.clear();
    });

    test('hasRole returns false when no user is signed in', () {
      expect(Session.hasRole(['admin']), isFalse);
    });

    test('hasRole returns true for super admin regardless of role', () {
      Session.user = const AuthUser(
        id: 1,
        username: 'superadmin',
        displayName: 'Super Admin',
        email: 'super@admin.com',
        isSuperAdmin: true,
      );
      Session.role = 'viewer'; // Even with a lower role

      expect(Session.hasRole(['admin']), isTrue);
      expect(Session.hasRole(['owner']), isTrue);
    });

    test('hasRole returns false for normal user without the required role', () {
      Session.user = const AuthUser(
        id: 2,
        username: 'normaluser',
        displayName: 'Normal User',
        email: 'normal@user.com',
        isSuperAdmin: false,
      );
      Session.role = 'viewer';

      expect(Session.hasRole(['admin', 'owner']), isFalse);
    });

    test('hasRole returns true for normal user with the required role', () {
      Session.user = const AuthUser(
        id: 2,
        username: 'normaluser',
        displayName: 'Normal User',
        email: 'normal@user.com',
        isSuperAdmin: false,
      );
      Session.role = 'admin';

      expect(Session.hasRole(['admin', 'owner']), isTrue);
    });

    test('canManage returns true for owner and admin', () {
      Session.user = const AuthUser(
        id: 2,
        username: 'normaluser',
        displayName: 'Normal User',
        email: 'normal@user.com',
        isSuperAdmin: false,
      );

      Session.role = 'owner';
      expect(Session.canManage, isTrue);

      Session.role = 'admin';
      expect(Session.canManage, isTrue);
    });

    test('canManage returns false for member and viewer', () {
      Session.user = const AuthUser(
        id: 2,
        username: 'normaluser',
        displayName: 'Normal User',
        email: 'normal@user.com',
        isSuperAdmin: false,
      );

      Session.role = 'member';
      expect(Session.canManage, isFalse);

      Session.role = 'viewer';
      expect(Session.canManage, isFalse);
    });

    test('canEdit returns true for owner, admin, and member', () {
      Session.user = const AuthUser(
        id: 2,
        username: 'normaluser',
        displayName: 'Normal User',
        email: 'normal@user.com',
        isSuperAdmin: false,
      );

      Session.role = 'owner';
      expect(Session.canEdit, isTrue);

      Session.role = 'admin';
      expect(Session.canEdit, isTrue);

      Session.role = 'member';
      expect(Session.canEdit, isTrue);
    });

    test('canEdit returns false for viewer', () {
      Session.user = const AuthUser(
        id: 2,
        username: 'normaluser',
        displayName: 'Normal User',
        email: 'normal@user.com',
        isSuperAdmin: false,
      );

      Session.role = 'viewer';
      expect(Session.canEdit, isFalse);
    });
  });
}
