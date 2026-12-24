-- Set only after with_scope has locked and verified the owner's membership.
CREATE FUNCTION managing_team() RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT current_setting('kantu.team_owner',true) = 'yes'
$$;
CREATE POLICY team_read ON memberships FOR SELECT USING (
    business_id = current_business() AND managing_team()
);
CREATE POLICY team_edit ON memberships FOR UPDATE USING (
    business_id = current_business() AND managing_team()
) WITH CHECK (business_id = current_business() AND managing_team());
GRANT UPDATE (role,branch_id) ON memberships TO kantu_runtime;

CREATE TABLE invites (
    business_id uuid NOT NULL REFERENCES businesses(id),
    id uuid NOT NULL,
    email text NOT NULL,
    digest bytea NOT NULL UNIQUE,
    role text NOT NULL CHECK (role IN ('owner','admin','cashier')),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes',
    PRIMARY KEY (business_id,id),
    UNIQUE (business_id,email)
);
ALTER TABLE invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE invites FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_invites ON invites USING (business_id = current_business() AND managing_team());
-- Before branch selection a verified recipient can consume only the matching code.
CREATE POLICY recipient_read ON invites FOR SELECT USING (
    encode(digest,'hex') = current_setting('kantu.invite_digest',true)
    AND email = (SELECT email FROM users WHERE id=current_account() AND verified)
);
CREATE POLICY recipient_delete ON invites FOR DELETE USING (
    business_id = current_business() AND encode(digest,'hex') = current_setting('kantu.invite_digest',true)
);
GRANT SELECT,INSERT,DELETE ON invites TO kantu_runtime;
CREATE TABLE invite_branches (
    business_id uuid NOT NULL,
    invite_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    PRIMARY KEY (business_id,invite_id,branch_id),
    FOREIGN KEY (business_id,invite_id) REFERENCES invites(business_id,id) ON DELETE CASCADE,
    FOREIGN KEY (business_id,branch_id) REFERENCES branches(business_id,id)
);
ALTER TABLE invite_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE invite_branches FORCE ROW LEVEL SECURITY;
CREATE POLICY invite_assign ON invite_branches FOR INSERT WITH CHECK (
    business_id=current_business() AND managing_team()
);
CREATE POLICY invite_view ON invite_branches FOR SELECT USING (
    business_id=current_business() AND EXISTS (
        SELECT FROM invites WHERE business_id=current_business() AND id=invite_id
    )
);
GRANT SELECT,INSERT ON invite_branches TO kantu_runtime;
CREATE POLICY join_team ON memberships FOR INSERT WITH CHECK (
    business_id=current_business() AND user_id=current_account() AND EXISTS (
        SELECT FROM invites i JOIN invite_branches b ON (i.business_id,i.id)=(b.business_id,b.invite_id)
        WHERE i.business_id=current_business() AND i.role=memberships.role
        AND b.branch_id=memberships.branch_id AND i.expires_at>now()
    )
);

-- memberships.branch_id remains the default branch for the business selector.
CREATE TABLE additional_branches (
    business_id uuid NOT NULL,
    user_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    PRIMARY KEY (business_id,user_id,branch_id),
    FOREIGN KEY (business_id,user_id) REFERENCES memberships(business_id,user_id) ON DELETE CASCADE,
    FOREIGN KEY (business_id,branch_id) REFERENCES branches(business_id,id)
);
ALTER TABLE additional_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE additional_branches FORCE ROW LEVEL SECURITY;
CREATE POLICY own_assignments ON additional_branches FOR SELECT USING (
    business_id=current_business() AND user_id=current_account()
);
CREATE POLICY team_assign ON additional_branches USING (business_id=current_business() AND managing_team());
CREATE POLICY accept_assignments ON additional_branches FOR INSERT WITH CHECK (
    business_id=current_business() AND user_id=current_account() AND EXISTS (
        SELECT FROM invite_branches b WHERE b.branch_id=additional_branches.branch_id
    )
);
GRANT SELECT,INSERT,DELETE ON additional_branches TO kantu_runtime;

CREATE FUNCTION assigned_branch(account_id uuid, default_id uuid, candidate uuid, member_role text)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT member_role='owner' OR candidate=default_id OR EXISTS (
        SELECT FROM additional_branches WHERE business_id=current_business()
        AND user_id=account_id AND branch_id=candidate
    )
$$;

GRANT DELETE ON memberships TO kantu_runtime;
CREATE POLICY revoke_access ON memberships FOR DELETE USING (
    business_id=current_business() AND managing_team()
);
-- Lock the code before copying assignments so a concurrent resend cannot replace it.
GRANT UPDATE (id) ON invites TO kantu_runtime;
CREATE POLICY lock_invite ON invites FOR UPDATE USING (
    encode(digest,'hex') = current_setting('kantu.invite_digest',true)
) WITH CHECK (false);

DROP POLICY tenant_branches ON branches;
CREATE POLICY tenant_branches ON branches FOR SELECT USING (
    business_id=current_business() AND EXISTS (
        SELECT FROM memberships m WHERE m.business_id=branches.business_id
        AND m.user_id=current_account() AND assigned_branch(m.user_id,m.branch_id,branches.id,m.role)
    )
);
