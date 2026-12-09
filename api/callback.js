// api/callback.js (OAuth2 Login + Discord Profile Card untuk Otakuanime)
import { connectToDatabase } from './db.js';

const TARGET_GUILD_ID = '798751181508837376';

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
  const { code, state, action, userId } = req.query;

  const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
  const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
  const REDIRECT_URI = process.env.DISCORD_REDIRECT_URI;
  const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;

  // =========================================================================
  // 1. ENDPOINT PROFILE CARD MEMBER (/api/callback?action=profile_card&userId=...)
  // =========================================================================
  if (action === 'profile_card') {
    if (!userId) {
      return res.status(400).json({ success: false, error: 'userId wajib disertakan.' });
    }

    try {
      const { db } = await connectToDatabase();
      const profilesCol = db.collection('member_profiles');
      const donationsCol = db.collection('trakteer_donations');
      const usersCol = db.collection('users');

      let profile = await profilesCol.findOne({ userId: String(userId) });

      if (!profile) {
        const savedUser = await usersCol.findOne({ id: String(userId) });
        const userObj = savedUser || {};

        profile = {
          userId: String(userId),
          username: userObj.username || 'unknown',
          globalName: userObj.global_name || userObj.username || 'Member Otakuanime',
          avatar: userObj.avatar || null,
          banner: userObj.banner || null,
          accentColor: userObj.accent_color
            ? `#${userObj.accent_color.toString(16).padStart(6, '0')}`
            : '#c8102e',
          joinedAt: null,
          accountCreatedAt: getSnowflakeDate(userId),
          roles: [{ id: 'member', name: 'Otakuanime Member', color: '#c8102e', position: 1 }],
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

          if (userRes.ok) {
            const fetchedUserData = await userRes.json();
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
                accentColor: profile.accentColor || '#c8102e',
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
          accentColor: profile.accentColor || '#c8102e',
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
  // 2. OAUTH2 LOGIN DISCORD (Jika tidak ada code, redirect ke halaman utama)
  // =========================================================================
  if (!code) {
    if (action === 'login') {
      const targetState = state || 'home';
      const oauthUrl = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=identify&state=${encodeURIComponent(targetState)}`;
      return res.redirect(302, oauthUrl);
    }
    return res.redirect('/');
  }

  try {
    // Tukar authorization code dengan access token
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

    // Ambil data profil user dari API Discord
    const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
      headers: {
        Authorization: `${tokenData.token_type} ${tokenData.access_token}`,
      },
    });

    const userData = await userResponse.json();

    // Simpan / Perbarui Data User di MongoDB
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
          }
        },
        { upsert: true }
      );
    } catch (dbError) {
      console.error('Gagal menyimpan ke MongoDB:', dbError.message);
    }

    // Redirect kembali ke halaman Otakuanime dengan data user
    const encodedUserData = encodeURIComponent(JSON.stringify(userData));
    let targetPath = '/';
    if (state === 'anime') {
      targetPath = '/anime';
    } else if (state === 'bookmark') {
      targetPath = '/bookmark';
    }

    return res.redirect(`${targetPath}?user=${encodedUserData}`);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
