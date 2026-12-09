use crate::cli::Common;
use std::sync::Arc;
use tokio_rustls::rustls;

fn read(path: &str) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("{path}: {e}"))
}

pub(super) fn config(common: &Common) -> Result<Arc<rustls::ClientConfig>, String> {
    use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
    let mut roots = rustls::RootCertStore::empty();
    if let Some(ca) = &common.ca {
        for cert in CertificateDer::pem_slice_iter(&read(ca)?) {
            roots
                .add(cert.map_err(|e| format!("{ca}: {e}"))?)
                .map_err(|e| e.to_string())?;
        }
    } else if !common.insecure {
        // Reading the OS trust store costs ~70 ms on macOS; skip it when nothing is verified.
        for cert in rustls_native_certs::load_native_certs().certs {
            let _ = roots.add(cert);
        }
    }
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?;
    let builder = if roots.is_empty() && !common.insecure {
        builder.with_root_certificates(roots)
    } else {
        let verifier = certificate::Verifier::new(common.insecure, roots, provider)?;
        builder.dangerous().with_custom_certificate_verifier(Arc::new(verifier))
    };
    let mut config = match (&common.cert, &common.key) {
        (Some(cert), Some(key)) => {
            let certs = CertificateDer::pem_slice_iter(&read(cert)?)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("{cert}: {e}"))?;
            let key = PrivateKeyDer::from_pem_slice(&read(key)?).map_err(|e| format!("{key}: {e}"))?;
            builder.with_client_auth_cert(certs, key).map_err(|e| e.to_string())?
        }
        _ => builder.with_no_client_auth(),
    };
    config.alpn_protocols = common.alpn.iter().map(|p| p.as_bytes().to_vec()).collect();
    Ok(Arc::new(config))
}

mod certificate {
    use std::sync::Arc;
    use tokio_rustls::rustls::{
        self,
        client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
        pki_types::{CertificateDer, ServerName, UnixTime},
        DigitallySignedStruct, SignatureScheme,
    };

    #[derive(Debug)]
    pub struct Verifier {
        trust: Option<Arc<rustls::client::WebPkiServerVerifier>>,
        algorithms: rustls::crypto::WebPkiSupportedAlgorithms,
    }

    impl Verifier {
        pub fn new(
            insecure: bool,
            roots: rustls::RootCertStore,
            provider: Arc<rustls::crypto::CryptoProvider>,
        ) -> Result<Self, String> {
            let algorithms = provider.signature_verification_algorithms;
            let trust = if insecure {
                None
            } else {
                Some(
                    rustls::client::WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider)
                        .build()
                        .map_err(|e| e.to_string())?,
                )
            };
            Ok(Self { trust, algorithms })
        }
    }

    impl ServerCertVerifier for Verifier {
        fn verify_server_cert(
            &self,
            leaf: &CertificateDer<'_>,
            chain: &[CertificateDer<'_>],
            name: &ServerName<'_>,
            ocsp: &[u8],
            now: UnixTime,
        ) -> Result<ServerCertVerified, rustls::Error> {
            let Some(trust) = &self.trust else {
                return Ok(ServerCertVerified::assertion());
            };
            trust.verify_server_cert(leaf, chain, name, ocsp, now).map_err(|err| {
                if err != rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer) {
                    return err;
                }
                // WebPKI reports all untrusted chains as UnknownIssuer. OpenSSL describes the
                // chain supplied by the server. This classification only runs after rejection.
                let reason = match chain.last() {
                    None if self_issued(leaf) => "self-signed certificate",
                    None => "unable to verify the first certificate",
                    Some(root) if self_issued(root) => "self-signed certificate in certificate chain",
                    Some(_) => "unable to get local issuer certificate",
                };
                rustls::CertificateError::Other(rustls::OtherError(Arc::new(std::io::Error::other(reason)))).into()
            })
        }
        fn verify_tls12_signature(
            &self,
            m: &[u8],
            c: &CertificateDer<'_>,
            d: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls12_signature(m, c, d, &self.algorithms)
        }
        fn verify_tls13_signature(
            &self,
            m: &[u8],
            c: &CertificateDer<'_>,
            d: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls13_signature(m, c, d, &self.algorithms)
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            self.algorithms.supported_schemes()
        }
    }

    /// In TBSCertificate, the issuer and subject distinguished names surround the validity field.
    fn self_issued(cert: &[u8]) -> bool {
        fn field<'a>(bytes: &mut &'a [u8]) -> Option<&'a [u8]> {
            let length = *bytes.get(1)?;
            let mut body = bytes.get(2..)?;
            let len = if length & 0x80 == 0 {
                usize::from(length)
            } else {
                let n = usize::from(length & 0x7f);
                if n == 0 || n > std::mem::size_of::<usize>() {
                    return None;
                }
                let size = body.get(..n)?.iter().fold(0usize, |sum, b| sum * 256 + usize::from(*b));
                body = body.get(n..)?;
                size
            };
            let value = body.get(..len)?;
            *bytes = body.get(len..)?;
            Some(value)
        }
        fn names(mut cert: &[u8]) -> Option<bool> {
            let mut seq = field(&mut cert)?;
            let mut tbs = field(&mut seq)?;
            if tbs.first() == Some(&0xa0) {
                field(&mut tbs)?;
            } // explicit version
            field(&mut tbs)?; // serial
            field(&mut tbs)?; // signature algorithm
            let issuer = field(&mut tbs)?;
            field(&mut tbs)?; // validity
            Some(issuer == field(&mut tbs)?)
        }
        names(cert) == Some(true)
    }
}
