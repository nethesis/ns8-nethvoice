// chat-gateway: XEP-0357 push app server (Web Push, Acrobits PNM) and the Acrobits web services.
package main

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/address"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/api"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/consultation"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/logx"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/push"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/store"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/svcauth"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/xmppc"
)

func required(k string) string {
	v := os.Getenv(k)
	if v == "" {
		log.Fatalf("%s is required", k)
	}
	return v
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

// Run only in the chat server's pre-start container, as the archive owner.
// In rollback journal mode even a short read can make ejabberd lose a MAM
// insert while still delivering the stanza to the connected client.
func prepareArchive(path string) error {
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)")
	if err != nil {
		return err
	}
	defer db.Close()
	var mode string
	if err := db.QueryRow("PRAGMA journal_mode=WAL").Scan(&mode); err != nil {
		return err
	}
	if mode != "wal" {
		return fmt.Errorf("unexpected archive journal mode %q", mode)
	}
	return nil
}

func main() {
	log.SetFlags(0)
	if len(os.Args) == 2 && os.Args[1] == "--prepare-archive" {
		if err := prepareArchive("/opt/ejabberd/database/chat.db"); err != nil {
			log.Fatal(err)
		}
		return
	}
	// Addresses and ports come from the module unit: no defaults, a missing one stops here.
	host := required("CHAT_HOST")               // the XMPP domain, chat.internal
	publicHost := required("CHAT_PUBLIC_HOST")  // the CTI host clients reach
	secret := required("CHAT_COMPONENT_SECRET") // the push component's password
	service := svcauth.Secret(os.Getenv)        // service passwords: their own key
	listen := required("CHAT_LISTEN")
	c2s := required("CHAT_C2S_ADDR")
	componentAddr := required("CHAT_COMPONENT_ADDR")
	mwURL := required("CHAT_MIDDLEWARE_URL")
	ejabberdAPI := required("CHAT_EJABBERD_API")
	uploadURL := required("CHAT_UPLOAD_URL")
	dataDir := env("CHAT_DATA_DIR", "/data")
	archiveDB := env("CHAT_ARCHIVE_DB", "/ejabberd/chat.db")
	pnmURL := env("CHAT_PNM_URL", "https://pnm.cloudsoftphone.com/pnm2/send")
	api.GuestAppDir = env("CHAT_GUEST_APP_DIR", api.GuestAppDir)
	retention, err := strconv.Atoi(env("CHAT_RETENTION_DAYS", "365"))
	if err != nil || retention < 1 {
		retention = 365
	}

	st, err := store.Open(dataDir)
	if err != nil {
		log.Fatalf("store: %v", err)
	}
	router, err := push.NewRouter(st, pnmURL)
	if err != nil {
		log.Fatalf("push: %v", err)
	}
	mw := api.NewMiddleware(mwURL)
	mw.OnSeen = st.SeenUser
	srv := &api.Server{Host: host, C2SAddr: c2s, PushService: address.Push(host), VAPIDPublic: router.VAPIDPublic, Store: st, MW: mw, EjabberdAPI: ejabberdAPI, UploadURL: uploadURL, PublicHost: publicHost, Archive: &api.Archive{Path: archiveDB}, Retention: retention, Secret: service, CTIConfig: env("CHAT_CTI_CONFIG", "")}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	router.RoomName = push.RoomName
	srv.RoomName = push.RoomName
	router.Names = mw.Name
	router.Address = mw.Extension
	router.Guest = srv.WakeGuest
	router.DND = func(ctx context.Context, username string) bool { return mw.Presence(ctx, username) == "dnd" }
	privateHTTP := startConsultation(ctx, srv, router)
	router.ArchiveID = func(ctx context.Context, user, peer string) string {
		ses, err := xmppc.Dial(ctx, c2s, host, user, svcauth.Password(service, user, host, time.Now()))
		if err != nil {
			log.Printf("push: archive id for %s: %v", user, err)
			return ""
		}
		defer ses.Close()
		m, err := ses.Last(ctx, peer)
		if err != nil {
			log.Printf("push: archive id for %s with %s: %v", user, peer, err)
			return ""
		}
		return m.ID
	}
	go push.ServeComponent(ctx, componentAddr, host, secret, router)
	// CTI groups as rooms: soon after start, then every GroupsEvery.
	go func() {
		for wait := 20 * time.Second; ; wait = api.GroupsEvery {
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
				gctx, cancel := context.WithTimeout(ctx, time.Minute)
				srv.SyncGroups(gctx)
				cancel()
			}
		}
	}()
	// Accounts gone from the CTI: a minute after start, then every ten minutes.
	go func() {
		for wait := time.Minute; ; wait = 10 * time.Minute {
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
				rctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
				srv.Reconcile(rctx)
				cancel()
			}
		}
	}()

	// Online without the chat any more: a minute after start, then every two minutes.
	go func() {
		for wait := time.Minute; ; wait = 2 * time.Minute {
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
				kctx, cancel := context.WithTimeout(ctx, time.Minute)
				srv.KickRevoked(kctx)
				cancel()
			}
		}
	}()

	hs := &http.Server{Addr: listen, Handler: srv.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		logx.Debugf("chat-gateway: listening on %s for %s", listen, host)
		if err := hs.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http: %v", err)
		}
	}()
	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = hs.Shutdown(shutdown)
	if privateHTTP != nil {
		_ = privateHTTP.Shutdown(shutdown)
	}
}

func startConsultation(ctx context.Context, srv *api.Server, router *push.Router) *http.Server {
	private := consultation.New(srv.Store, srv.Host, srv)
	go private.Sweep(ctx)
	listen := os.Getenv("CHAT_CONSULTATION_LISTEN")
	if listen == "" {
		return nil
	}
	token := os.Getenv("VOICE_AGENT_CHAT_TOKEN")
	read, err := consultation.Reader(os.Getenv("VOICE_AGENT_RECIPIENT_URL"), os.Getenv("VOICE_AGENT_RECIPIENT_TOKEN"))
	if !consultation.Loopback(listen) || err != nil || len(token) < 32 {
		log.Print("consultation disabled: incomplete listener configuration")
		return nil
	}
	listener, err := net.Listen("tcp", listen)
	if err != nil {
		log.Print("consultation disabled: loopback port unavailable")
		return nil
	}
	private.Token, private.Read = token, read
	srv.MobileConsultation = private.MobileAllowed
	srv.ChatAgents = consultation.AgentDirectory(os.Getenv("VOICE_AGENT_RECIPIENT_URL"), os.Getenv("VOICE_AGENT_RECIPIENT_TOKEN"))
	privateHTTP := &http.Server{Addr: listen, Handler: private.Handler(), ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, WriteTimeout: 15 * time.Second, MaxHeaderBytes: 8192}
	srv.Store.SeenUser(consultation.Identity, "Call consultation assistant")
	router.DND = func(ctx context.Context, user string) bool {
		return private.DND(ctx, user) || srv.MW.Presence(ctx, user) == "dnd"
	}
	go func() {
		if err := privateHTTP.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Print("private consultation listener failed")
		}
	}()
	return privateHTTP
}
