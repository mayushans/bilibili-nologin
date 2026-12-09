// ==UserScript==
// @name         哔哩哔哩 未登录状态用户体验优化
// @namespace    https://github.com/mayushans/bilibili-nologin
// @version      0.2.8
// @description  优化哔哩哔哩未登录状态下的用户体验
// @author       MaYushan
// @match        https://www.bilibili.com/*
// @match        https://search.bilibili.com/*
// @match        https://space.bilibili.com/*
// @icon         https://www.bilibili.com/favicon.ico?v=1
// @license      MIT
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  "use strict";

  var TAG = "[bili-login-block]";
  // 真实用户操作后 3 秒内视为“用户主动触发”
  var GESTURE_WINDOW = 3000;
  // 点击登录入口后 15 秒内放行（首次点击要等 miniLogin 脚本下载完才弹窗）
  var INTENT_WINDOW = 15000;
  // 登录入口：点击这些位置时认为用户有登录意图
  var LOGIN_ENTRY = [
    ".header-avatar-unlogin-entry",
    ".header-avatar-unlogin-wrap",
    ".header-login-entry",
    "[class*='login' i]",
    "[id*='login' i]",
    "[data-mod='top_bar']",
  ].join(",");
  // 播放器里自动登录引导的 origin
  var AUTO_ORIGIN = /^(auto_entry|wechat_play|auto_)/;

  var lastGesture = 0;
  var lastIntent = 0;
  // 用户主动发起的登录流程（如点弹幕框）放行一段时间，覆盖 SDK 下载耗时
  var popupAllowedUntil = 0;

  function markGesture() {
    lastGesture = Date.now();
  }

  window.addEventListener("pointerdown", function (e) {
    if (e.isTrusted) markGesture();
  }, true);
  window.addEventListener("touchstart", function (e) {
    if (e.isTrusted) markGesture();
  }, true);
  window.addEventListener("keydown", function (e) {
    if (e.isTrusted) markGesture();
  }, true);
  window.addEventListener("click", function (e) {
    if (!e.isTrusted) return;
    markGesture();
    var target = e.target;
    if (target instanceof Element && target.closest(LOGIN_ENTRY)) {
      lastIntent = Date.now();
    }
  }, true);

  function isUserTriggered() {
    return Date.now() - lastGesture < GESTURE_WINDOW;
  }

  function hasLoginIntent() {
    return Date.now() - lastIntent < INTENT_WINDOW;
  }

  // 未登录访客会被服务端按 buvid3 识别，评论列表只下发 3~4 条并且直接 is_end=true，
  // 表现就是“只有几条评论 / 提示没有更多评论”。
  // 把 /x/v2/reply/wbi/main 改写成 api.bilibili.com 上的匿名请求（不带 Cookie），
  // 服务端就会正常返回完整分页，滚动加载/翻页不再被登录拦截。
  var COMMENT_LIST_API = "/x/v2/reply/wbi/main";
  var loginState = null; // null=未知，true/false=以 /x/web-interface/nav 为准
  var anonLogCount = 0;
  var loggedSkipLogged = false;

  function cookieHasLogin() {
    return /(?:^|;\s*)DedeUserID=\d+/.test(document.cookie);
  }

  function isLoggedIn() {
    return loginState === null ? cookieHasLogin() : loginState;
  }

  // Cookie 可能是过期残留（DedeUserID 在但会话已失效），
  // 用 nav 接口确认真实登录态，避免误判后不匿名化。
  var lastLoginRefresh = 0;
  function refreshLoginState() {
    var now = Date.now();
    if (now - lastLoginRefresh < 5000) return;
    lastLoginRefresh = now;
    try {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", "https://api.bilibili.com/x/web-interface/nav", true);
      xhr.withCredentials = true;
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        try {
          var data = JSON.parse(xhr.responseText);
          loginState = !!(data && data.data && data.data.isLogin);
        } catch (e) {}
      };
      xhr.send();
    } catch (e) {}
  }

  function commentRequest(rawUrl) {
    var url;
    try {
      url = new URL(rawUrl, location.href);
    } catch (e) {
      return null;
    }
    if (url.pathname !== COMMENT_LIST_API) return null;
    if (isLoggedIn()) {
      if (!loggedSkipLogged) {
        loggedSkipLogged = true;
        console.log(TAG, "已登录，评论请求保持携带 Cookie");
      }
      return null;
    }
    if (url.hostname === "api.bilibili.com") return { url: url.href };
    return { url: "https://api.bilibili.com" + url.pathname + url.search };
  }

  var rawXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var target = commentRequest(url);
    if (target) {
      if (target.url !== String(url)) arguments[1] = target.url;
      this.__biliAnonComment = true;
      if (anonLogCount < 3) {
        anonLogCount += 1;
        console.log(TAG, "评论列表请求已匿名化:", target.url);
      }
    }
    return rawXhrOpen.apply(this, arguments);
  };

  var rawXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (this.__biliAnonComment) {
      try {
        this.withCredentials = false;
      } catch (e) {}
    }
    return rawXhrSend.apply(this, arguments);
  };

  if (typeof window.fetch === "function") {
    var rawFetch = window.fetch;
    window.fetch = function (input, init) {
      var url;
      if (typeof input === "string") {
        url = input;
      } else if (input && (input.url || input.href)) {
        url = input.url || input.href;
      }
      var target = url ? commentRequest(url) : null;
      if (!target) return rawFetch.apply(this, arguments);
      var next = Object.assign({}, init || {}, { credentials: "omit" });
      var isRequest = typeof Request === "function" && input instanceof Request;
      var request = isRequest ? new Request(target.url, input) : target.url;
      if (anonLogCount < 3) {
        anonLogCount += 1;
        console.log(TAG, "评论列表请求已匿名化:", target.url);
      }
      return rawFetch.call(this, request, next);
    };
  }

  refreshLoginState();
  window.addEventListener("focus", refreshLoginState);

  // ---- 搜索页 / 个人主页的登录引导 ----
  // 这两处不经过 MiniLogin 构造，而是直接调用页面已有 Vue 实例的 showFn，
  // 绕过构造拦截，所以这里补两层：拦截个人主页视频卡片的点击劫持 + 清理登录遮罩。
  var SPACE_VIDEO_SELECTOR = [
    ".bili-video-card a[href]",
    ".upload-video-card a.title[href]",
    "a.top-video__title[href]",
    "a.bili-dyn-card-video[href]",
    ".bili-dyn-card-ugc__wrap",
  ].join(",");

  document.addEventListener(
    "click",
    function (event) {
      if (!event.isTrusted || event.button > 1) return;
      if (location.hostname !== "space.bilibili.com") return;
      var target = event.target;
      if (!target || typeof target.closest !== "function") return;
      if (target.closest(".bili-dyn-card-video__mark")) return;
      var card = target.closest(SPACE_VIDEO_SELECTOR);
      if (!card) return;
      var anchor = card.tagName === "A" ? card : card.querySelector("a[href]");
      if (!anchor) return;
      // 站点在捕获阶段 preventDefault 后弹登录；这里更早截住，让浏览器按默认行为跳转
      event.stopImmediatePropagation();
      if (!target.closest("a[href]")) window.location.assign(anchor.href);
    },
    true
  );

  var LOGIN_MASK_SELECTOR = ".bili-mini-mask,.bili-mini-login,.bili-mini-login-v2";

  function cleanupLoginMasks() {
    if (!document.body) return;
    if (isUserTriggered() || hasLoginIntent()) return;
    var masks = document.querySelectorAll(LOGIN_MASK_SELECTOR);
    for (var i = 0; i < masks.length; i++) {
      try {
        masks[i].remove();
      } catch (e) {}
    }
    document.body.classList.remove("search-login-guide");
    document.body.classList.remove("space-home-login-guide");
  }

  var loginMaskTimer = null;
  function scheduleLoginMaskCleanup() {
    if (loginMaskTimer) return;
    loginMaskTimer = setTimeout(function () {
      loginMaskTimer = null;
      cleanupLoginMasks();
    }, 120);
  }

  function watchLoginMasks() {
    if (typeof MutationObserver !== "function" || !document.documentElement) return;
    try {
      var observer = new MutationObserver(scheduleLoginMaskCleanup);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
    scheduleLoginMaskCleanup();
  }

  watchLoginMasks();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", watchLoginMasks);
  }
  setTimeout(scheduleLoginMaskCleanup, 1500);
  setTimeout(scheduleLoginMaskCleanup, 4000);


  // 登录引导会先 player.pause()，弹窗被拦后画面会一直停住，这里补一次播放
  function resumePlayer(player) {
    var p = player || window.player;
    try {
      if (!p || typeof p.play !== "function") return;
      if (document.hidden) return;
      if (typeof p.isPaused === "function" && !p.isPaused()) return;
      var ret = p.play();
      if (ret && typeof ret.catch === "function") ret.catch(function () {});
    } catch (e) {}
  }

  // MiniLogin 的 showComponent 是实例自身的属性（构造时赋值），
  // 因此必须在实例创建时包一层，而不能改原型。
  function guardInstance(instance) {
    if (!instance || typeof instance.showComponent !== "function") return instance;
    var rawShow = instance.showComponent;
    instance.showComponent = function () {
      if (!isUserTriggered() && Date.now() >= popupAllowedUntil) {
        console.log(TAG, "已拦截一次非用户触发的登录弹窗");
        resumePlayer();
        return;
      }
      return rawShow.apply(this, arguments);
    };
    return instance;
  }

  var wrappedClasses = new WeakMap();

  function wrapClass(MiniLoginClass) {
    if (typeof MiniLoginClass !== "function") return MiniLoginClass;
    if (wrappedClasses.has(MiniLoginClass)) return wrappedClasses.get(MiniLoginClass);
    var wrapped = new Proxy(MiniLoginClass, {
      construct: function (target, args, newTarget) {
        var instance = Reflect.construct(target, args, newTarget);
        return guardInstance(instance);
      },
    });
    wrappedClasses.set(MiniLoginClass, wrapped);
    return wrapped;
  }

  // 官方 SDK 通过 window.MiniLogin = Bk 挂载全局类，
  // 这里拦截赋值，保证所有入口拿到的都是包过的类。
  var MiniLoginClass = null;
  Object.defineProperty(window, "MiniLogin", {
    configurable: true,
    enumerable: true,
    get: function () {
      return MiniLoginClass;
    },
    set: function (value) {
      MiniLoginClass = wrapClass(value);
    },
  });

  // 兜底：openQuickLogin 打开登录引导前会 requestStatue(Normal) 退出全屏，
  // 调用栈里能直接看到 openQuickLogin。
  function patchPlayer(player) {
    if (!player || player.__biliLoginPatched) return player;
    try {
      player.__biliLoginPatched = true;
      var rawRequestStatue = player.requestStatue;
      if (typeof rawRequestStatue === "function") {
        player.requestStatue = function () {
          var stack = new Error().stack || "";
          if (stack.indexOf("openQuickLogin") !== -1 && !hasLoginIntent()) {
            console.log(TAG, "已拦下登录引导的退出全屏");
            return;
          }
          return rawRequestStatue.apply(this, arguments);
        };
      }
    } catch (e) {}
    return player;
  }

  var playerValue;
  Object.defineProperty(window, "player", {
    configurable: true,
    enumerable: true,
    get: function () {
      return playerValue;
    },
    set: function (value) {
      playerValue = patchPlayer(value);
    },
  });

  // 视频页的自动登录策略（播放 60s / 后台 300s / 微信内 / 开播引导）
  var AUTO_STRATEGIES = [
    "loginVersionBackBlock",
    "loginVersionEveryPlayInternval",
    "loginVersionWechat",
    "loginVersionGuideOnStart",
  ];

  function patchVideoComponent(component) {
    if (!component || component.__biliLoginPatched) return false;
    if (typeof component.openQuickLogin !== "function") return false;
    // 只认视频页那个 mixin（首映聊天室等组件也有同名方法）
    if (typeof component.loginVersionEveryPlayInternval !== "function") return false;

    component.__biliLoginPatched = true;

    // 关掉自动策略的注册，避免暂停/退出全屏/弹窗
    AUTO_STRATEGIES.forEach(function (name) {
      if (typeof component[name] === "function") {
        component[name] = function () {};
      }
    });

    var rawOpen = component.openQuickLogin;
    component.openQuickLogin = function (entry, options) {
      // 试看（充电专属）的登录限制保持原样
      if (options && options.trial) return rawOpen.apply(this, arguments);
      var isAuto = !options || AUTO_ORIGIN.test(String(options.origin || ""));
      if (!isUserTriggered() || (isAuto && !hasLoginIntent())) {
        console.log(TAG, "已拦截视频页自动登录引导");
        resumePlayer(this.player);
        return;
      }
      popupAllowedUntil = Date.now() + INTENT_WINDOW;
      return rawOpen.apply(this, arguments);
    };
    return true;
  }

  function patchVideoPage() {
    var root = document.getElementById("app");
    var vm = root && root.__vue__;
    if (!vm) return false;
    var found = false;
    (function walk(node) {
      if (!node || found) return;
      if (patchVideoComponent(node)) {
        found = true;
        return;
      }
      var children = node.$children || [];
      for (var i = 0; i < children.length; i++) walk(children[i]);
    })(vm);
    return found;
  }

  // 视频页是 Vue 2 SSR 挂载到 #app，__vue__ 需要等挂载完成
  var patchTries = 0;
  (function tryPatch() {
    if (patchVideoPage()) return;
    patchTries += 1;
    if (patchTries < 60) setTimeout(tryPatch, 200);
  })();

  // 新评论区是 <bili-comments> 自定义元素，未登录时：
  //   limitMaskState = xS({user, count})
  //   非空 -> showEnd = true 且 replies.slice(0, 2)
  // 把 limitMaskState 变成恒为 null 的访问器，即可跳过截断和登录遮罩。
  function patchCommentClass(ctor) {
    if (!ctor || !ctor.prototype) return;
    var proto = ctor.prototype;
    try {
      Object.defineProperty(proto, "limitMaskState", {
        configurable: true,
        get: function () {
          return null;
        },
        set: function () {},
      });
      console.log(TAG, "已关闭评论区未登录截断");
    } catch (e) {}

    // 排序切换（最热=3 / 最新=2）原本对未登录直接弹登录框、不切换，
    // 这里跳过登录判断，直接改 mode 并重新拉列表。
    var rawModeChange = proto.handleModeChange;
    if (typeof rawModeChange === "function" && !rawModeChange.__biliLoginPatched) {
      var handleModeChange = function (event) {
        if (this.user) return rawModeChange.apply(this, arguments);
        var mode = event && event.detail;
        if (!mode) return;
        this.mode = mode;
        this.clearList();
        this.showContinuations = true;
        console.log(TAG, "未登录切换评论排序 mode=" + mode);
        return this.getList();
      };
      handleModeChange.__biliLoginPatched = true;
      proto.handleModeChange = handleModeChange;
    }
  }

  function patchCommentElement() {
    if (!window.customElements || typeof window.customElements.define !== "function") return;
    if (window.customElements.define.__biliLoginPatched) return;

    var rawDefine = window.customElements.define;
    var define = function (name, ctor, options) {
      if (name === "bili-comments") patchCommentClass(ctor);
      return rawDefine.call(this, name, ctor, options);
    };
    define.__biliLoginPatched = true;
    window.customElements.define = define;

    // 极端情况：元素已经注册过，补一次补丁
    try {
      var registered = window.customElements.get("bili-comments");
      if (registered) patchCommentClass(registered);
    } catch (e) {}
  }

  patchCommentElement();

  var styleNode = document.createElement("style");
  styleNode.textContent = ".adblock-tips,.bili-header__bar .v-popover,.vip-login-tip,.login-tip{ display: none !important; }";
  (document.head || document.documentElement).appendChild(styleNode);
})();
