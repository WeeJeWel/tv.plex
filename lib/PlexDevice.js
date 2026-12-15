'use strict';

const Homey = require('homey');

const PlexAPI = require('./PlexAPI');
const PlexUtil = require('./PlexUtil');

module.exports = class PlexDevice extends Homey.Device {

  static POLL_INTERVAL = 1000 * 60; // Every minute

  async onInit() {
    this.pollInterval = this.homey.setInterval(() => this.poll(), this.constructor.POLL_INTERVAL);
    this.poll();

    if (this.hasCapability('speaker_track')) {
      this.removeCapability('speaker_track').catch(this.error);
    }

    if (this.hasCapability('speaker_album')) {
      this.removeCapability('speaker_album').catch(this.error);
    }

    if (this.hasCapability('speaker_artist')) {
      this.removeCapability('speaker_artist').catch(this.error);
    }

    // this.sessionImage = null;
    // this.image = await this.homey.images.createImage();
    // this.image.setUrl(null);
    // await this.setAlbumArtImage(this.image);

    this.sessionStates = {
      // [sessionKey]: { state }
    };

    // Sessions we have fired 'player_start' for, so that 'resumed' only
    // means paused -> playing on a session this app saw start.
    this.sessionsStarted = {};
  }

  async onInitPlexAPI() {
    const { machineIdentifier } = this.getData();
    const { token } = this.getStore();

    this.api = new PlexAPI({
      homey: this.homey,
      token,
      machineIdentifier,
    });

    await this.api.connect()
      .then(() => {
        this.api.on('message', message => {
          this.onMessage(message).catch(this.error);
        });
      })
      .catch(err => {
        delete this.api;
        throw err;
      });
  }

  async onDeleted() {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
    }
  }

  async onMessage(message) {
    // this.log('onMessage', message);

    switch (message.type) {
      case 'playing':
        await this.onMessagePlaying(message['PlaySessionStateNotification'][0]);
        break;
      default:
        break;
    }
  }

  async onMessagePlaying({ sessionKey, key, state }) {
    if (state === 'buffering') return;
    const previousState = this.sessionStates[sessionKey];
    if (previousState === state) return;
    this.sessionStates[sessionKey] = state;

    let session;
    try {
      session = await this.api.getSessionCached({ sessionKey });
    } catch (err) {
      this.error(`Error Getting Session ${sessionKey}: ${err.message}`);
      // Roll back so a later notification for this session is handled again.
      // A session that is already gone stays 'stopped'.
      if (state !== 'stopped') {
        if (previousState === undefined) delete this.sessionStates[sessionKey];
        else this.sessionStates[sessionKey] = previousState;
      }
      return;
    }

    const tokens = {
      playerTitle: session['Player']['title'],
      playerId: session['Player']['machineIdentifier'],
      playerAddress: session['Player']['address'],
      mediaTitle: PlexUtil.getTitle(session),
      userTitle: session['User']['title'],
    };

    switch (state) {
      case 'playing': {
        const resumed = previousState === 'paused' && this.sessionsStarted[sessionKey] === true;

        const mediaImage = await this.homey.images.createImage();
        try {
          const url = await this.api.url;
          const thumb = PlexUtil.getThumb(session);
          mediaImage.setUrl(`${url}${thumb}?X-Plex-Token=${this.api.token}`);
        } catch (err) {
          this.error(`Error Creating Media Image: ${err.message}`);
        } finally {
          // Clear the image after 5 minutes
          this.homey.setTimeout(() => {
            mediaImage.unregister().catch(this.error);
          }, 1000 * 60 * 5);
        }

        // Unchanged behaviour first: 'started' fires on start and on resume.
        await this.homey.flow.getDeviceTriggerCard('player_start')
          .trigger(this, { ...tokens, mediaImage, resumed });
        this.sessionsStarted[sessionKey] = true;

        // Additional, separate card; a failure here never affects 'started'.
        if (resumed) {
          await this.homey.flow.getDeviceTriggerCard('player_resume')
            .trigger(this, tokens)
            .catch(err => this.error(`Error Triggering player_resume: ${err.message}`));
        }
        break;
      }
      case 'paused': {
        await this.homey.flow.getDeviceTriggerCard('player_pause')
          .trigger(this, tokens);
        break;
      }
      case 'stopped': {
        delete this.sessionsStarted[sessionKey];
        await this.homey.flow.getDeviceTriggerCard('player_stop')
          .trigger(this, tokens);
        break;
      }
      default:
        break;
    }
  }

  poll() {
    if (!this.api) {
      this.log('Trying to connect...');
      this.onInitPlexAPI()
        .then(() => {
          this.setAvailable().catch(this.error);
        })
        .catch(err => {
          this.error(`Error Connecting: ${err.message}`);
          this.setUnavailable(err).catch(this.error);
        });
    }
    // Get Sessions
    // this.api.getSessions()
    //   .then(sessions => {
    //     const [session] = sessions;

    //     if (session) {
    //       // Set Capabilities
    //       this.setCapabilityValue('speaker_track', session.title || null).catch(this.error);
    //       this.setCapabilityValue('speaker_artist', session.grandparentTitle || null).catch(this.error);
    //       this.setCapabilityValue('speaker_album', session.parentTitle || null).catch(this.error);

    //       const thumb = PlexUtil.getThumb(session);

    //       // Set Image
    //       if (this.sessionImage !== thumb) {
    //         // Create the Image URL
    //         Promise.resolve().then(async () => {
    //           const url = await this.api.url;
    //           this.sessionImage = `${url}${thumb}?X-Plex-Token=${this.api.token}`;

    //           // Register the Image
    //           if (this.sessionImage.startsWith('https:')) {
    //             this.image.setUrl(this.sessionImage);
    //           } else {
    //             this.image.setStream(async stream => {
    //               const res = await fetch(this.sessionImage);
    //               return res.body.pipe(stream);
    //             });
    //           }

    //           this.image.update().catch(this.error);
    //         }).catch(this.error);
    //       }
    //     } else {
    //       // Set Capabilities
    //       this.setCapabilityValue('speaker_track', null).catch(this.error);
    //       this.setCapabilityValue('speaker_artist', null).catch(this.error);
    //       this.setCapabilityValue('speaker_album', null).catch(this.error);

    //       // Set Image
    //       if (this.sessionImage !== null) {
    //         this.sessionImage = null;
    //         this.image.setUrl(null);
    //         this.image.update().catch(this.error);
    //       }
    //     }
    //   })
    //   .then(() => {
    //     this.setAvailable();
    //   })
    //   .catch(err => {
    //     this.error(err.message || err.toString());
    //     this.setUnavailable(err);
    //   });

    // Get Recently Added
    this.api.getLibraryRecentlyAdded()
      .then(items => {
        const previouslyMostRecentlyAddedAt = this.getStoreValue('mostRecentlyAddedAt');
        const mostRecentItem = items[0];
        if (!mostRecentItem) return;
        const mostRecentItemAddedAt = mostRecentItem.addedAt;

        // If nothing has changed
        if (previouslyMostRecentlyAddedAt === mostRecentItemAddedAt) {
          return;
        }

        // Set the new value
        this.setStoreValue('mostRecentlyAddedAt', mostRecentItemAddedAt).catch(this.error);

        // If this is the first time, stop here.
        // We don't want all existing items to be trigger as 'new'.
        if (previouslyMostRecentlyAddedAt === null) {
          return;
        }

        // Loop new items
        items
          .filter(item => {
            return item.addedAt > previouslyMostRecentlyAddedAt;
          })
          .forEach((item, i) => {
            const title = PlexUtil.getTitle(item);

            this.log(`Added: ${title}`);

            // Set Timeout to prevent Flow Rate Limits
            this.homey.setTimeout(() => {
              Promise.resolve().then(async () => {
                const image = await this.homey.images.createImage();
                const imageUrl = await (async () => {
                  const apiUrl = await this.api.url;

                  if (Array.isArray(item.Image)) {
                    const coverPoster = item.Image.find(image => image.type === 'coverPoster');
                    if (coverPoster) {
                      return `${apiUrl}${coverPoster.url}?X-Plex-Token=${this.api.token}`;
                    }
                  }

                  return `${apiUrl}${item.art}?X-Plex-Token=${this.api.token}`;
                })();
                image.setUrl(imageUrl);

                await this.homey.flow
                  .getDeviceTriggerCard('recently_added')
                  .trigger(this, {
                    title,
                    image,
                  })
              }).catch(this.error);
            }, i * 2000);
          });
      })
      .catch(err => {
        this.error(err.message || err.toString());
      });
  }

  /**
   * Whether a player currently has a session in the given state.
   * Asks the server for its live sessions, so the answer stays correct
   * after an app restart or a missed websocket message.
   * The player matches on name (case-insensitive substring) or exact Player ID.
   */
  async isPlayerInState({ player, state }) {
    if (!this.api) {
      throw new Error('Not connected to the Plex Media Server');
    }

    const query = String(player || '').trim().toLowerCase();
    if (!query) {
      throw new Error('Enter a player name or Player ID');
    }

    // 'buffering' happens mid-playback; it still counts as playing.
    const states = state === 'playing' ? ['playing', 'buffering'] : [state];

    const sessions = await this.api.getSessions();
    const players = sessions.map(session => {
      const sessionPlayer = session['Player'] || {};
      return {
        title: String(sessionPlayer['title'] || '').toLowerCase(),
        id: String(sessionPlayer['machineIdentifier'] || '').toLowerCase(),
        state: sessionPlayer['state'],
      };
    });

    // An exact name or Player ID match wins over a substring match,
    // so 'TV' does not match every player with 'TV' in its name.
    const exact = players.filter(p => p.title === query || p.id === query);
    const matches = exact.length ? exact : players.filter(p => p.title.includes(query));
    return matches.some(p => states.includes(p.state));
  }

  async rescanLibrary({ key }) {
    await this.api.rescanLibrary({ key });
  }

  async refreshLibrary({ key }) {
    await this.api.refreshLibrary({ key });
  }

  async getLibrarySections() {
    return this.api.getLibrarySections();
  }

  async getLibraryRecentlyAdded() {
    const url = await this.api.url;
    return this.api.getLibraryRecentlyAdded()
      .then(items => {
        return items.map(item => ({
          title: PlexUtil.getTitle(item),
          image: `${url}${PlexUtil.getThumb(item)}?X-Plex-Token=${this.api.token}`,
        }));
      })
      .catch(err => {
        this.error(err.message || err.toString());
      });
  }

};
