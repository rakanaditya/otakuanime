// api/callback.js (OAuth2 Login + Linked Role Verification + Discord Profile Card + Party Join Verifier)
import { connectToDatabase } from './db.js';

const TARGET_GUILD_ID = '798751181508837376';
const DEFAULT_PARTY_MAX = 10;

// Hitung tanggal pembuatan akun otomatis dari Discord Snowflake ID
function getSnowflakeDate(userId) {
  try {
    const discordEpoch = 1420070400000n;
    const timestamp = (BigInt(userId) >> 22n) + discordEpoch;
    return new Date(Number(timestamp));
  } catch (_) {
    return null;
  }
}

export default async function handler(req, res) {
  const { code, state, action, userId, partyOwner, max } = req.query;

  const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
  const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
  const REDIRECT_URI = process.env.DISCORD_REDIRECT_URI;
  const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;

  // =========================================================================
  // 0A. ENDPOINT PROFILE CARD MEMBER (/api/callback?action=profile_card&userId=...)
  // =========================================================================
  if (action === 'profile_card') {
    if (!userId) {
      return res.status(400).json({ success: false, error: 'userId wajib disertakan.' });
    }

    try {
      const { db } = await connectToDatabase();
      const profilesCol = db.collection('member_profiles');
      const donationsCol = db.collection('trakteer_donations');
      const giveawaysCol = db.collection('giveaways');
      const usersCol = db.collection('users');

      let profile = await profilesCol.findOne({ userId: String(userId) });

      if (!profile) {
        const savedUser = await usersCol.findOne({ id: String(userId) });
        let userObj = savedUser || {};

        if (!userObj.username) {
          const sampleGw = await giveawaysCol.findOne({
            $or: [{ 'participants.id': String(userId) }, { 'winners.id': String(userId) }]
          });
          userObj =
            sampleGw?.winners?.find(u => u.id === String(userId)) ||
            sampleGw?.participants?.find(u => u.id === String(userId)) ||
            {};
        }

        profile = {
          userId: String(userId),
          username: userObj.username || 'unknown',
          globalName: userObj.global_name || userObj.username || 'Member Komunitas',
          avatar: userObj.avatar || null,
          banner: userObj.banner || null,
          accentColor: userObj.accent_color ? `#${userObj.accent_color.toString(16).padStart(6, '0')}` : '#5865f2',
          joinedAt: null,
          accountCreatedAt: getSnowflakeDate(userId),
          roles: [{ id: 'member', name: 'Community Member', color: '#818cf8', position: 1 }],
          boostCount: 0,
          voiceSeconds: 0,
          messageCount: 0
        };
      }

      if (BOT_TOKEN) {
        try {
          const [userRes, memberRes, guildRolesRes] = await Promise.all([
            fetch(`https://discord.com/api/v10/users/${userId}`, {
              headers: { Authorization: `Bot ${BOT_TOKEN}` }
            }),
            fetch(`https://discord.com/api/v10/guilds/${TARGET_GUILD_ID}/members/${userId}`, {
              headers: { Authorization: `Bot ${BOT_TOKEN}` }
            }),
            fetch(`https://discord.com/api/v10/guilds/${TARGET_GUILD_ID}/roles`, {
              headers: { Authorization: `Bot ${BOT_TOKEN}` }
            })
          ]);

          let fetchedUserData = null;
          if (userRes.ok) {
            fetchedUserData = await userRes.json();
            profile.username = fetchedUserData.username || profile.username;
            profile.globalName = fetchedUserData.global_name || fetchedUserData.username || profile.globalName;
            profile.avatar = fetchedUserData.avatar || profile.avatar;
            profile.banner = fetchedUserData.banner || null;
            if (fetchedUserData.accent_color != null) {
              profile.accentColor = `#${fetchedUserData.accent_color.toString(16).padStart(6, '0')}`;
            } else if (fetchedUserData.banner_color) {
              profile.accentColor = fetchedUserData.banner_color;
            }
          }

          let guildBannerHash = null;
          if (memberRes.ok) {
            const memberData = await memberRes.json();
            if (memberData.user) {
              profile.username = memberData.user.username || profile.username;
              profile.globalName = memberData.user.global_name || memberData.user.username || profile.globalName;
              profile.avatar = memberData.user.avatar || profile.avatar;
              if (!profile.banner && memberData.user.banner) {
                profile.banner = memberData.user.banner;
              }
            }
            if (memberData.banner) {
              guildBannerHash = memberData.banner;
            }
            if (memberData.joined_at) {
              profile.joinedAt = new Date(memberData.joined_at);
            }

            if (guildRolesRes.ok && Array.isArray(memberData.roles)) {
              const allGuildRoles = await guildRolesRes.json();
              const roleMap = new Map(allGuildRoles.map(r => [r.id, r]));
              const mappedRoles = memberData.roles
                .map(rId => roleMap.get(rId))
                .filter(Boolean)
                .sort((a, b) => b.position - a.position)
                .map(r => ({
                  id: r.id,
                  name: r.name,
                  color: r.color ? `#${r.color.toString(16).padStart(6, '0')}` : '#94a3b8',
                  position: r.position
                }));

              if (mappedRoles.length > 0) {
                profile.roles = mappedRoles;
              }
            }
          }

          profile.guildBanner = guildBannerHash;

          await profilesCol.updateOne(
            { userId: String(userId) },
            {
              $set: {
                username: profile.username,
                globalName: profile.globalName,
                avatar: profile.avatar || null,
                banner: profile.banner || null,
                guildBanner: guildBannerHash || null,
                accentColor: profile.accentColor || '#5865f2',
                ...(profile.joinedAt ? { joinedAt: profile.joinedAt } : {}),
                ...(Array.isArray(profile.roles) ? { roles: profile.roles } : {}),
                updatedAt: new Date()
              }
            },
            { upsert: true }
          );
        } catch (_) {}
      }

      const escapedUsername = (profile.username || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const donationQuery = {
        status: 'completed',
        $or: [
          { discordUserId: String(userId) },
          ...(escapedUsername ? [{ supporter_name: { $regex: new RegExp(`^${escapedUsername}$`, 'i') } }] : [])
        ]
      };

      const completedDonations = await donationsCol.find(donationQuery).toArray();
      const totalDonationRp = completedDonations.reduce((sum, d) => sum + (Number(d.numericAmount) || 0), 0);

      const allProfiles = await profilesCol.find({}).toArray();

      const boostSorted = [...allProfiles].sort((a, b) => (b.boostCount || 0) - (a.boostCount || 0));
      const voiceSorted = [...allProfiles].sort((a, b) => (b.voiceSeconds || 0) - (a.voiceSeconds || 0));
      const msgSorted = [...allProfiles].sort((a, b) => (b.messageCount || 0) - (a.messageCount || 0));

      const boostRankIdx = boostSorted.findIndex(p => p.userId === String(userId));
      const voiceRankIdx = voiceSorted.findIndex(p => p.userId === String(userId));
      const msgRankIdx = msgSorted.findIndex(p => p.userId === String(userId));

      const avatarUrl = profile.avatar
        ? `https://cdn.discordapp.com/avatars/${userId}/${profile.avatar}.${profile.avatar.startsWith('a_') ? 'gif' : 'png'}?size=256`
        : 'https://cdn.discordapp.com/embed/avatars/0.png';

      let bannerUrl = null;
      if (profile.guildBanner) {
        const ext = String(profile.guildBanner).startsWith('a_') ? 'gif' : 'png';
        bannerUrl = `https://cdn.discordapp.com/guilds/${TARGET_GUILD_ID}/users/${userId}/banners/${profile.guildBanner}.${ext}?size=1024`;
      } else if (profile.banner) {
        const ext = String(profile.banner).startsWith('a_') ? 'gif' : 'png';
        bannerUrl = `https://cdn.discordapp.com/banners/${userId}/${profile.banner}.${ext}?size=1024`;
      }

      return res.status(200).json({
        success: true,
        profile: {
          userId: String(userId),
          displayName: profile.globalName || profile.username,
          username: profile.username,
          avatarUrl,
          bannerUrl,
          accentColor: profile.accentColor || '#5865f2',
          roles: profile.roles && profile.roles.length > 0
            ? profile.roles
            : [{ id: 'member', name: 'Member', color: '#94a3b8', position: 0 }],
          accountCreatedAt: profile.accountCreatedAt || getSnowflakeDate(userId),
          joinedAt: profile.joinedAt || null,
          stats: {
            totalDonationRp,
            donationCount: completedDonations.length,
            boostCount: profile.boostCount || 0,
            boostRank: boostRankIdx >= 0 ? boostRankIdx + 1 : null,
            voiceSeconds: profile.voiceSeconds || 0,
            voiceRank: voiceRankIdx >= 0 ? voiceRankIdx + 1 : null,
            messageCount: profile.messageCount || 0,
            messageRank: msgRankIdx >= 0 ? msgRankIdx + 1 : null
          }
        }
      });
    } catch (err) {
      console.error('Profile Card Error di callback.js:', err);
      return res.status(500).json({ success: false, error: 'Gagal memuat data profil member.' });
    }
  }

  // =========================================================================
  // 0A-2. ENDPOINT PAPAN LEADERBOARD KOMUNITAS (/api/callback?action=community_leaderboard)
  // =========================================================================
  if (action === 'community_leaderboard') {
    try {
      const { db } = await connectToDatabase();
      const profilesCol = db.collection('member_profiles');
      const donationsCol = db.collection('trakteer_donations');

      const [allProfiles, completedDonations] = await Promise.all([
        profilesCol.find({}).toArray(),
        donationsCol.find({ status: 'completed' }).toArray()
      ]);

      const profileById = new Map();
      const profileByUsername = new Map();
      allProfiles.forEach(p => {
        if (p.userId) profileById.set(String(p.userId), p);
        if (p.username) profileByUsername.set(String(p.username).toLowerCase(), p);
      });

      const donationMap = new Map();
      completedDonations.forEach(d => {
        const amount = Number(d.numericAmount) || 0;
        if (amount <= 0) return;

        let matchedProfile = d.discordUserId ? profileById.get(String(d.discordUserId)) : null;
        if (!matchedProfile && d.supporter_name) {
          matchedProfile = profileByUsername.get(String(d.supporter_name).toLowerCase()) || null;
        }

        const key = matchedProfile?.userId || (d.discordUserId ? String(d.discordUserId) : `name:${(d.supporter_name || 'anon').toLowerCase()}`);
        const existing = donationMap.get(key) || {
          userId: matchedProfile?.userId || (d.discordUserId ? String(d.discordUserId) : null),
          displayName: matchedProfile?.globalName || d.supporter_name || 'Supporter',
          username: matchedProfile?.username || (d.supporter_name || 'supporter').toLowerCase().replace(/\s+/g, ''),
          avatarUrl: matchedProfile?.avatar
            ? `https://cdn.discordapp.com/avatars/${matchedProfile.userId}/${matchedProfile.avatar}.${matchedProfile.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128`
            : (d.supporter_avatar || 'https://cdn.discordapp.com/embed/avatars/0.png'),
          totalDonationRp: 0,
          donationCount: 0
        };

        existing.totalDonationRp += amount;
        existing.donationCount += 1;
        donationMap.set(key, existing);
      });

      const formatMemberRow = (p) => ({
        userId: String(p.userId),
        displayName: p.globalName || p.username || 'Member',
        username: p.username || 'unknown',
        avatarUrl: p.avatar
          ? `https://cdn.discordapp.com/avatars/${p.userId}/${p.avatar}.${p.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128`
          : 'https://cdn.discordapp.com/embed/avatars/0.png',
        boostCount: Number(p.boostCount) || 0,
        voiceSeconds: Number(p.voiceSeconds) || 0,
        messageCount: Number(p.messageCount) || 0
      });

      const topDonations = Array.from(donationMap.values())
        .sort((a, b) => b.totalDonationRp - a.totalDonationRp)
        .slice(0, 10);

      const topBoosts = allProfiles
        .map(formatMemberRow)
        .filter(m => m.boostCount > 0)
        .sort((a, b) => b.boostCount - a.boostCount)
        .slice(0, 10);

      const topVoice = allProfiles
        .map(formatMemberRow)
        .filter(m => m.voiceSeconds > 0)
        .sort((a, b) => b.voiceSeconds - a.voiceSeconds)
        .slice(0, 10);

      const topMessages = allProfiles
        .map(formatMemberRow)
        .filter(m => m.messageCount > 0)
        .sort((a, b) => b.messageCount - a.messageCount)
        .slice(0, 10);

      return res.status(200).json({
        success: true,
        leaderboards: {
          donations: topDonations,
          boosts: topBoosts,
          voice: topVoice,
          messages: topMessages
        }
      });
    } catch (err) {
      console.error('Community Leaderboard Error di callback.js:', err);
      return res.status(500).json({ success: false, error: 'Gagal memuat papan leaderboard komunitas.' });
    }
  }

  // =========================================================================
  // 0B. DAFTARKAN METADATA LINKED ROLE (/api/callback?action=register_linked_role)
  // =========================================================================
  if (action === 'register_linked_role') {
    if (!BOT_TOKEN) {
      return res.status(500).json({ success: false, error: 'DISCORD_BOT_TOKEN belum diset di Environment Variables.' });
    }

    try {
      const metadataSchema = [
        {
          key: 'is_verified',
          name: 'Aditya RB Community Verified',
          description: 'Terverifikasi melalui Website Rakan Aditya Community',
          type: 7
        }
      ];

      const regRes = await fetch(`https://discord.com/api/v10/applications/${CLIENT_ID}/role-connections/metadata`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${BOT_TOKEN}`
        },
        body: JSON.stringify(metadataSchema)
      });

      const regData = await regRes.json();
      return res.status(regRes.status).json({
        success: regRes.ok,
        message: regRes.ok
          ? 'Metadata "Aditya RB Community Verified" berhasil didaftarkan!'
          : 'Gagal mendaftarkan metadata Linked Role.',
        data: regData
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  // =========================================================================
  // 0D. STATUS & RESET PARTY RPC (/api/callback?action=party_status&ownerId=...)
  // =========================================================================
  if (action === 'party_status' || action === 'party_reset' || action === 'party_remove') {
    const ownerId = String(req.query.ownerId || '628205121704296458');

    try {
      const { db } = await connectToDatabase();
      const partyCol = db.collection('active_party');

      if (action === 'party_reset' || action === 'party_remove') {
        const requesterId = String(req.query.requesterId || '');
        if (requesterId !== ownerId) {
          return res.status(403).json({
            success: false,
            error: 'Akses ditolak: hanya Owner Party yang dapat mengelola slot.'
          });
        }

        if (action === 'party_remove') {
          const targetUserId = String(req.query.targetUserId || '');
          const partyDoc = await partyCol.findOne({ ownerId });
          const maxSlots = Math.max(2, Number(partyDoc?.maxSlots) || DEFAULT_PARTY_MAX);
          const filteredMembers = (partyDoc?.members || []).filter(m => String(m.id) !== targetUserId);

          await partyCol.updateOne(
            { ownerId },
            { $set: { ownerId, maxSlots, members: filteredMembers, updatedAt: new Date() } },
            { upsert: true }
          );

          return res.status(200).json({
            success: true,
            ownerId,
            partySize: Math.min(maxSlots, 1 + filteredMembers.length),
            partyMax: maxSlots,
            members: filteredMembers
          });
        }

        const newMaxSlots = Math.max(2, Number(max) || DEFAULT_PARTY_MAX);
        await partyCol.updateOne(
          { ownerId },
          { $set: { ownerId, maxSlots: newMaxSlots, members: [], updatedAt: new Date() } },
          { upsert: true }
        );
        return res.status(200).json({
          success: true,
          ownerId,
          partySize: 1,
          partyMax: newMaxSlots,
          members: []
        });
      }

      const partyDoc = await partyCol.findOne({ ownerId });
      const members = Array.isArray(partyDoc?.members) ? partyDoc.members : [];
      const currentMax = Math.max(2, Number(partyDoc?.maxSlots) || DEFAULT_PARTY_MAX);
      const partySize = Math.min(currentMax, 1 + members.length);

      return res.status(200).json({
        success: true,
        ownerId,
        partySize,
        partyMax: currentMax,
        members
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  // =========================================================================
  // 0C. ENTRYPOINT VERIFY LINKED ROLE & PARTY JOIN
  // =========================================================================
  if (!code) {
    if (action === 'verify') {
      const oauthUrl = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=${encodeURIComponent('identify role_connections.write')}&state=linked_role`;
      return res.redirect(302, oauthUrl);
    }

    if (action === 'party_verify') {
      const targetOwner = String(partyOwner || '628205121704296458');
      const customState = `party_join:${targetOwner}`;
      const oauthUrl = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=${encodeURIComponent('identify role_connections.write')}&state=${encodeURIComponent(customState)}`;
      return res.redirect(302, oauthUrl);
    }

    return res.redirect('/');
  }

  try {
    // 1. Tukar authorization code dengan access token
    const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: REDIRECT_URI,
      }),
    });

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok) {
      return res.status(tokenResponse.status).json(tokenData);
    }

    // 2. Ambil data profil user dari API Discord
    const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
      headers: {
        Authorization: `${tokenData.token_type} ${tokenData.access_token}`,
      },
    });

    const userData = await userResponse.json();
    const isPartyJoinState = typeof state === 'string' && state.startsWith('party_join:');

    // 3. Simpan / Perbarui Data User di MongoDB
    try {
      const { db } = await connectToDatabase();
      const usersCollection = db.collection('users');

      await usersCollection.updateOne(
        { id: userData.id },
        {
          $set: {
            ...userData,
            access_token: tokenData.access_token,
            refresh_token: tokenData.refresh_token,
            last_login: new Date(),
            ...((state === 'linked_role' || isPartyJoinState) ? { linked_role_verified: true } : {})
          }
        },
        { upsert: true }
      );
    } catch (dbError) {
      console.error("Gagal menyimpan ke MongoDB:", dbError.message);
    }

    // 4A-PARTY. JIKA ALUR VERIFIKASI PARTY JOIN (state === 'party_join:ownerId')
    if (isPartyJoinState) {
      const [, targetOwner = '628205121704296458'] = state.split(':');

      // Update Linked Role metadata sekalian
      await fetch(`https://discord.com/api/v10/users/@me/applications/${CLIENT_ID}/role-connection`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `${tokenData.token_type} ${tokenData.access_token}`
        },
        body: JSON.stringify({
          platform_name: 'Aditya RB Community',
          platform_username: userData.global_name || userData.username,
          metadata: { is_verified: 1 }
        })
      }).catch(() => {});

      const { db } = await connectToDatabase();
      const partyCol = db.collection('active_party');

      const partyDoc = await partyCol.findOne({ ownerId: targetOwner });
      const maxSlots = Math.max(2, Number(partyDoc?.maxSlots) || DEFAULT_PARTY_MAX);
      const members = Array.isArray(partyDoc?.members) ? [...partyDoc.members] : [];

      const alreadyJoined = members.some(m => m.id === userData.id);
      const isOwnerSelf = userData.id === targetOwner;
      const currentOccupied = 1 + members.length;

      if (!isOwnerSelf && !alreadyJoined && currentOccupied >= maxSlots) {
        return res.status(200).send(`
          <!DOCTYPE html>
          <html lang="id">
          <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Slot Party Penuh</title>
          </head>
          <body style="background:#020617;color:#f8fafc;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;">
            <div style="background:#0f172a;border:1px solid #7f1d1d;border-radius:24px;padding:32px;max-width:420px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,0.5);">
              <div style="font-size:48px;margin-bottom:12px;">🚫</div>
              <h2 style="margin:0 0 8px;font-size:22px;color:#fca5a5;">Slot Party Sudah Penuh!</h2>
              <p style="margin:0 0 20px;font-size:14px;color:#94a3b8;line-height:1.6;">
                Maaf <b style="color:#fff;">${userData.global_name || userData.username}</b>, slot party saat ini sudah penuh (<b style="color:#f87171;">${maxSlots} of ${maxSlots}</b>). Coba lagi nanti ya!
              </p>
              <a href="/marinparty" style="display:inline-block;background:#334155;color:#fff;text-decoration:none;font-weight:600;font-size:13px;padding:10px 20px;border-radius:12px;">Lihat Status Party</a>
            </div>
          </body>
          </html>
        `);
      }

      if (!isOwnerSelf && !alreadyJoined) {
        members.push({
          id: userData.id,
          username: userData.username,
          globalName: userData.global_name || userData.username,
          joinedAt: new Date().toISOString()
        });

        await partyCol.updateOne(
          { ownerId: targetOwner },
          {
            $set: {
              ownerId: targetOwner,
              maxSlots,
              members,
              updatedAt: new Date()
            }
          },
          { upsert: true }
        );
      }

      const encodedUserData = encodeURIComponent(JSON.stringify(userData));
      return res.redirect(`/marinparty?user=${encodedUserData}`);
    }

    // 4A. JIKA ALUR LINKED ROLE (state === 'linked_role'), UPDATE METADATA ROLE DI DISCORD
    if (state === 'linked_role') {
      const updateRoleRes = await fetch(`https://discord.com/api/v10/users/@me/applications/${CLIENT_ID}/role-connection`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `${tokenData.token_type} ${tokenData.access_token}`
        },
        body: JSON.stringify({
          platform_name: 'Aditya RB Community',
          platform_username: userData.global_name || userData.username,
          metadata: {
            is_verified: 1
          }
        })
      });

      if (!updateRoleRes.ok) {
        const errText = await updateRoleRes.text();
        return res.status(500).send(`Gagal memperbarui Linked Role: ${errText}`);
      }

      return res.status(200).send(`
        <!DOCTYPE html>
        <html lang="id">
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Aditya RB Community Verified</title>
        </head>
        <body style="background:#020617;color:#f8fafc;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;">
          <div style="background:#0f172a;border:1px solid #334155;border-radius:24px;padding:32px;max-width:420px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,0.5);">
            <div style="font-size:48px;margin-bottom:12px;">✅</div>
            <h2 style="margin:0 0 8px;font-size:22px;color:#fff;">Verifikasi Berhasil!</h2>
            <p style="margin:0 0 20px;font-size:14px;color:#94a3b8;line-height:1.6;">
              Halo <b style="color:#fff;">${userData.global_name || userData.username}</b>, akun Discord kamu kini berstatus <b style="color:#818cf8;">Aditya RB Community Verified</b>. Silakan kembali ke Discord!
            </p>
            <a href="/" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600;font-size:13px;padding:10px 20px;border-radius:12px;">Kembali ke Website</a>
          </div>
        </body>
        </html>
      `);
    }

    // 4B. REDIRECT LOGIN WEB BIASA KE HALAMAN TUJUAN
    const encodedUserData = encodeURIComponent(JSON.stringify(userData));
    
    let targetPath = '/';
    if (state === 'giveaway') {
      targetPath = '/giveaway';
    } else if (state === 'marin') {
      targetPath = '/marin';
    } else if (state === 'marinparty') {
      targetPath = '/marinparty';
    } else if (state === 'rating') {
      targetPath = '/rating';
    } else if (state === 'gachaw') {
      targetPath = '/gachaw';
    } else if (state === 'giveawayleaderboard') {
      targetPath = '/giveawayleaderboard';
    }

    return res.redirect(`${targetPath}?user=${encodedUserData}`);

  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
